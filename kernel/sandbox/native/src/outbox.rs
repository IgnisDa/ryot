use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::protocol::{ChunkedType, Outbound, PART_BYTES, encode_outbound, frame, split};

struct Message {
    generation: u32,
    seq: u64,
    frame_type: ChunkedType,
    body: Outbound,
}

/// What an execution still has to send. The writer encodes a message only once the one before it is
/// written, because the backend's memory plan counts one encoded message per execution.
#[derive(Default)]
struct Queue {
    messages: VecDeque<Message>,
    frames: VecDeque<Vec<u8>>,
}

enum Next {
    Control(Vec<u8>),
    Frame(String, Vec<u8>),
    Message(String, Message),
}

#[derive(Default)]
struct State {
    control: VecDeque<Vec<u8>>,
    order: VecDeque<String>,
    /// Holds an execution until its last frame is written.
    queues: HashMap<String, Queue>,
    written_control: u64,
    queued_control: u64,
    writing: bool,
    closed: bool,
}

struct Inner {
    state: Mutex<State>,
    ready: Condvar,
    flushed: Condvar,
}

/// Outbound frame scheduler. Each execution has its own queue; the writer takes one part at a time
/// round-robin, so a large chunked frame never holds the connection. Senders never wait.
#[derive(Clone)]
pub struct Outbox(Arc<Inner>);

impl Default for Outbox {
    fn default() -> Self {
        Self(Arc::new(Inner {
            state: Mutex::default(),
            ready: Condvar::new(),
            flushed: Condvar::new(),
        }))
    }
}

/// Reports a host result as taken when dropped, which is when Rust stops holding its bytes.
pub struct ResultReceipt {
    pub outbox: Outbox,
    pub generation: u32,
    pub handle: String,
    pub seq: u64,
}

impl Drop for ResultReceipt {
    fn drop(&mut self) {
        self.outbox.control(&Outbound::HostResultTaken {
            generation: self.generation,
            handle: std::mem::take(&mut self.handle),
            seq: self.seq,
        });
    }
}

impl Outbox {
    pub fn control(&self, message: &Outbound) -> u64 {
        let mut state = self.0.state.lock().expect("outbox");
        state.control.push_back(frame(&encode_outbound(message)));
        state.queued_control += 1;
        self.0.ready.notify_one();
        state.queued_control
    }

    pub fn flush_control(&self, ticket: u64, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut state = self.0.state.lock().expect("outbox");
        while state.written_control < ticket {
            let now = Instant::now();
            if now >= deadline || state.closed {
                return false;
            }
            state = self
                .0
                .flushed
                .wait_timeout(state, deadline - now)
                .expect("outbox")
                .0;
        }
        true
    }

    pub fn drain(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let mut state = self.0.state.lock().expect("outbox");
        while state.writing || !state.control.is_empty() || !state.order.is_empty() {
            let now = Instant::now();
            if now >= deadline || state.closed {
                return;
            }
            state = self
                .0
                .flushed
                .wait_timeout(state, deadline - now)
                .expect("outbox")
                .0;
        }
    }

    pub fn send(
        &self,
        generation: u32,
        handle: &str,
        seq: u64,
        frame_type: ChunkedType,
        body: Outbound,
    ) {
        let mut state = self.0.state.lock().expect("outbox");
        if !state.queues.contains_key(handle) {
            state.order.push_back(handle.to_owned());
        }
        let queue = state.queues.entry(handle.to_owned()).or_default();
        queue.messages.push_back(Message {
            generation,
            seq,
            frame_type,
            body,
        });
        self.0.ready.notify_one();
    }

    fn next(&self) -> Next {
        let mut state = self.0.state.lock().expect("outbox");
        loop {
            if let Some(bytes) = state.control.pop_front() {
                state.writing = true;
                return Next::Control(bytes);
            }
            if let Some(handle) = state.order.pop_front() {
                state.writing = true;
                let queue = state.queues.get_mut(&handle).expect("queued execution");
                if let Some(bytes) = queue.frames.pop_front() {
                    return Next::Frame(handle, bytes);
                }
                let message = queue.messages.pop_front().expect("non-empty queue");
                return Next::Message(handle, message);
            }
            state = self.0.ready.wait(state).expect("outbox");
        }
    }

    pub fn run_writer(&self, mut socket: impl Write) {
        loop {
            let (handle, bytes, later) = match self.next() {
                Next::Control(bytes) => (None, bytes, VecDeque::new()),
                Next::Frame(handle, bytes) => (Some(handle), bytes, VecDeque::new()),
                Next::Message(handle, message) => {
                    let mut frames = encode_frames(&handle, message);
                    let first = frames.pop_front().expect("message frame");
                    (Some(handle), first, frames)
                }
            };
            let written = socket.write_all(&bytes).and_then(|()| socket.flush());
            drop(bytes);
            let mut state = self.0.state.lock().expect("outbox");
            state.writing = false;
            if let Some(handle) = handle {
                let queue = state.queues.get_mut(&handle).expect("queued execution");
                queue.frames.extend(later);
                if queue.frames.is_empty() && queue.messages.is_empty() {
                    state.queues.remove(&handle);
                } else {
                    state.order.push_back(handle);
                }
            } else {
                state.written_control += 1;
            }
            if written.is_err() {
                state.closed = true;
                self.0.flushed.notify_all();
                return;
            }
            self.0.flushed.notify_all();
        }
    }
}

fn encode_frames(handle: &str, message: Message) -> VecDeque<Vec<u8>> {
    let payload = encode_outbound(&message.body);
    if payload.len() <= PART_BYTES {
        return VecDeque::from([frame(&payload)]);
    }
    split(
        message.generation,
        handle,
        message.seq,
        message.frame_type,
        &payload,
    )
    .into_iter()
    .map(|part| frame(&encode_outbound(&Outbound::Part(part))))
    .collect()
}
