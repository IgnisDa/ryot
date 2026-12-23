use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::pin::Pin;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use deno_core::futures::executor::block_on;
use deno_core::{
    JsRuntime, ModuleLoadOptions, ModuleLoadReferrer, ModuleLoadResponse, ModuleLoader,
    ModuleResolveResponse, ModuleSource, ModuleSourceCode, ModuleSpecifier, ModuleType,
    PollEventLoopOptions, ResolutionKind, RuntimeOptions, SourceCodeCacheInfo, v8,
};
use deno_error::JsErrorBox;
use serde_json::value::RawValue;
use tokio::sync::{Semaphore, oneshot};

use crate::admission::{Admitted, CpuLease, LaneSlots};
use crate::code_cache::CodeCache;
use crate::console::{ConsoleCollector, MESSAGE_BYTES, truncate_utf8};
use crate::os::ThreadClock;
use crate::outbox::{Outbox, ResultReceipt};
use crate::protocol::{
    ChunkedType, Finished, HostOutcome, LimitKind, NAME_LENGTH, Outbound, Outcome, Phase, Run,
    Usage,
};
use crate::registry::{Entry, Meter, StopCause};
use crate::sha256;
use crate::snapshots::Snapshot;
use crate::surface::{
    Bridge, ConsoleSinkHandle, ExecutionClock, HostBridge, HostFuture, HostText,
    ResolutionRejection, ryot,
};

const RESULT_BYTES: usize = ChunkedType::Done.message_bytes();
pub const HOST_ARGS_BYTES: usize = 1024 * 1024;
pub const HOST_CALLS: u32 = 1_000;
pub const CONCURRENT_HOST_CALLS: usize = 4;
const HEAP_HEADROOM: usize = 32 * 1024 * 1024;
const HEAP_EXTENSIONS: usize = 2;
/// Heap V8 may still allocate after the limit while termination unwinds.
pub const HEAP_HEADROOM_BYTES: u64 = (HEAP_HEADROOM * HEAP_EXTENSIONS) as u64;

thread_local! {
    static RUNNING: RefCell<Option<String>> = const { RefCell::new(None) };
}

type Escalation = Box<dyn Fn(&str) + Send + Sync>;

static ESCALATION: OnceLock<Escalation> = OnceLock::new();

pub(crate) fn set_running(handle: Option<String>) {
    RUNNING.with(|running| *running.borrow_mut() = handle);
}

pub fn set_escalation(escalate: impl Fn(&str) + Send + Sync + 'static) {
    ESCALATION.set(Box::new(escalate)).ok();
}

fn escalate_running() {
    let handle = RUNNING.with(|running| running.try_borrow().ok().and_then(|value| value.clone()));
    if let (Some(handle), Some(escalate)) = (handle, ESCALATION.get()) {
        escalate(&handle);
    }
}

pub fn abort_on_panic() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        escalate_running();
        std::process::abort();
    }));
}

/// V8 cannot continue after a fatal OOM, which happens when a builtin keeps allocating after
/// termination was requested; report the running execution before the process ends.
unsafe extern "C" fn out_of_memory(_location: *const std::ffi::c_char, _details: &v8::OomDetails) {
    escalate_running();
    std::process::abort();
}

struct ArrayBufferBudget {
    used: AtomicUsize,
    /// Whether the latest allocation found no room. V8 collects garbage and asks again before it
    /// gives up, so a refusal only ends the run when nothing was allocated after it.
    refused: AtomicBool,
    peak: AtomicUsize,
    limit: usize,
}

impl ArrayBufferBudget {
    fn claim(&self, length: usize) -> bool {
        let previous = self.used.fetch_add(length, Ordering::SeqCst);
        if previous.saturating_add(length) > self.limit {
            self.used.fetch_sub(length, Ordering::SeqCst);
            self.refused.store(true, Ordering::SeqCst);
            return false;
        }
        self.refused.store(false, Ordering::SeqCst);
        self.peak.fetch_max(previous + length, Ordering::SeqCst);
        true
    }

    /// Why the run cannot go on, when what V8 last asked for did not fit.
    fn exhausted(&self) -> Option<String> {
        self.refused
            .load(Ordering::SeqCst)
            .then(|| format!("ArrayBuffer limit of {} bytes exceeded", self.limit))
    }
}

#[derive(Default)]
struct PeakMemory {
    heap: AtomicUsize,
    external: AtomicUsize,
}

impl PeakMemory {
    fn sample(&self, isolate: &mut v8::Isolate) {
        let statistics = isolate.get_heap_statistics();
        self.heap
            .fetch_max(statistics.used_heap_size(), Ordering::SeqCst);
        self.external
            .fetch_max(statistics.external_memory(), Ordering::SeqCst);
    }
}

/// Samples heap usage before each collection, when it is at a local peak.
///
/// # Safety
///
/// `data` must point to a `PeakMemory` that outlives the isolate, and V8 must invoke this on the
/// isolate's own thread.
unsafe extern "C" fn sample_before_collection(
    isolate: v8::UnsafeRawIsolatePtr,
    _type: v8::GCType,
    _flags: v8::GCCallbackFlags,
    data: *mut c_void,
) {
    // SAFETY: `execute` registers its PeakMemory, which it drops only after the runtime.
    let peak = unsafe { &*data.cast_const().cast::<PeakMemory>() };
    // SAFETY: V8 invokes GC callbacks on the isolate's own thread with a live isolate.
    let mut isolate = unsafe { v8::Isolate::from_raw_isolate_ptr(isolate) };
    peak.sample(&mut isolate);
}

unsafe extern "C" fn allocate(budget: &ArrayBufferBudget, length: usize) -> *mut c_void {
    if !budget.claim(length) {
        return std::ptr::null_mut();
    }
    // SAFETY: calloc has no preconditions; V8 handles a null result as an allocation failure.
    unsafe { libc::calloc(1, length.max(1)) }
}

unsafe extern "C" fn allocate_uninitialized(
    budget: &ArrayBufferBudget,
    length: usize,
) -> *mut c_void {
    if !budget.claim(length) {
        return std::ptr::null_mut();
    }
    // SAFETY: malloc has no preconditions; V8 handles a null result as an allocation failure.
    unsafe { libc::malloc(length.max(1)) }
}

unsafe extern "C" fn free(budget: &ArrayBufferBudget, data: *mut c_void, length: usize) {
    budget.used.fetch_sub(length, Ordering::SeqCst);
    // SAFETY: V8 only frees buffers this allocator returned.
    unsafe { libc::free(data) }
}

unsafe extern "C" fn drop_budget(budget: *const ArrayBufferBudget) {
    // SAFETY: the pointer came from Arc::into_raw when the allocator was created.
    unsafe { drop(Arc::from_raw(budget)) }
}

static ALLOCATOR: v8::RustAllocatorVtable<ArrayBufferBudget> = v8::RustAllocatorVtable {
    allocate,
    allocate_uninitialized,
    free,
    drop: drop_budget,
    max_allocation_size: None,
};

unsafe extern "C" fn deny_wasm(
    _context: v8::Local<v8::Context>,
    _source: v8::Local<v8::String>,
) -> bool {
    false
}

/// Runs on the isolate thread when the watchdog asks for an external-memory check.
///
/// # Safety
///
/// `data` must be an `Arc<Entry>` released with `Arc::into_raw`, and V8 must invoke this on the
/// isolate's own thread.
pub unsafe extern "C" fn check_external_memory(
    isolate: v8::UnsafeRawIsolatePtr,
    data: *mut c_void,
) {
    // SAFETY: the watchdog passes an Arc<Entry> leaked with Arc::into_raw; this callback is its only owner.
    let entry = unsafe { Arc::from_raw(data.cast_const().cast::<Entry>()) };
    // SAFETY: V8 invokes interrupt callbacks on the isolate's own thread with a live isolate.
    let mut isolate = unsafe { v8::Isolate::from_raw_isolate_ptr(isolate) };
    let exceeds = |isolate: &mut v8::Isolate| {
        isolate.get_heap_statistics().external_memory() as u64 > entry.limits.external_bytes
    };
    let mut exceeded = exceeds(&mut isolate);
    if exceeded {
        // V8 counts buffers the script has let go of until it collects them.
        isolate.low_memory_notification();
        exceeded = exceeds(&mut isolate);
    }
    entry.state().interrupt = None;
    if exceeded {
        entry.exceed(
            LimitKind::External,
            format!(
                "external memory limit of {} bytes exceeded",
                entry.limits.external_bytes
            ),
        );
    }
}

struct ExecutionLoader {
    snapshot: Arc<Snapshot>,
    module: ModuleSpecifier,
    sha256: String,
    source: RefCell<Option<String>>,
    code_cache: Arc<CodeCache>,
    rejection: ResolutionRejection,
}

impl ExecutionLoader {
    fn reject(&self, message: String) -> JsErrorBox {
        let error = JsErrorBox::type_error(message.clone());
        *self.rejection.0.borrow_mut() = Some(message);
        error
    }
}

impl ModuleLoader for ExecutionLoader {
    fn source_map_source_exists(&self, file_name: &str) -> Option<bool> {
        // deno_core rewrites relative source-map filenames only when the loader confirms them.
        Some(file_name.starts_with("ryot-module:/"))
    }

    fn resolve(
        &self,
        specifier: &str,
        _referrer: &str,
        _kind: ResolutionKind,
    ) -> ModuleResolveResponse {
        if specifier == self.module.as_str() {
            return Ok(self.module.clone());
        }
        let imports = &self.snapshot.imports;
        let target = imports
            .get(specifier)
            .or_else(|| imports.values().find(|target| *target == specifier));
        match target {
            Some(target) => ModuleSpecifier::parse(target).map_err(JsErrorBox::from_err),
            None => Err(self.reject(format!("import not allowed: {specifier}"))),
        }
    }

    fn load(
        &self,
        specifier: &ModuleSpecifier,
        _referrer: Option<&ModuleLoadReferrer>,
        _options: ModuleLoadOptions,
    ) -> ModuleLoadResponse {
        let source = (*specifier == self.module)
            .then(|| self.source.borrow_mut().take())
            .flatten();
        ModuleLoadResponse::Sync(match source {
            Some(source) => Ok(ModuleSource::new(
                ModuleType::JavaScript,
                ModuleSourceCode::String(source.into()),
                specifier,
                // The verified SHA-256 keys the cache; deno_core only passes this hash back.
                Some(SourceCodeCacheInfo {
                    hash: 0,
                    data: self
                        .code_cache
                        .get(&self.sha256)
                        .map(|data| Cow::Owned(data.to_vec())),
                }),
            )),
            None => Err(self.reject(format!("module not available: {specifier}"))),
        })
    }

    /// deno_core reports a cache after compiling without one or after V8 rejected the supplied one.
    fn code_cache_ready(
        &self,
        _specifier: ModuleSpecifier,
        _hash: u64,
        code_cache: &[u8],
    ) -> Pin<Box<dyn Future<Output = ()>>> {
        self.code_cache.insert(&self.sha256, code_cache);
        Box::pin(std::future::ready(()))
    }
}

const JOURNAL_READ: &str = "journalRead";

struct HostLink {
    entry: Arc<Entry>,
    lease: Rc<CpuLease>,
    outbox: Outbox,
    generation: u32,
    next: Cell<u64>,
    calls: Cell<u32>,
    slots: Arc<Semaphore>,
}

impl HostLink {
    fn next_seq(&self) -> u64 {
        let seq = self.next.get();
        self.next.set(seq + 1);
        seq
    }
}

fn host_arguments(args: String) -> Result<Box<RawValue>, String> {
    if args.len() > HOST_ARGS_BYTES {
        return Err(format!(
            "Host call arguments exceed {HOST_ARGS_BYTES} bytes"
        ));
    }
    RawValue::from_string(args).map_err(|error| error.to_string())
}

fn send_host_call(
    outbox: &Outbox,
    generation: u32,
    entry: &Entry,
    seq: u64,
    name: String,
    args: Box<RawValue>,
) {
    let call = Outbound::HostCall {
        generation,
        handle: entry.handle.clone(),
        seq,
        name,
        args,
    };
    outbox.send(generation, &entry.handle, seq, ChunkedType::HostCall, call);
}

fn settle(
    outcome: Result<HostOutcome, oneshot::error::RecvError>,
    receipt: ResultReceipt,
) -> Result<HostText, String> {
    match outcome {
        Ok(HostOutcome::Success(value)) => Ok(HostText {
            text: value.into_string(),
            receipt: Box::new(receipt),
        }),
        Ok(HostOutcome::Failure(message)) => Err(message),
        Err(_) => Err("Host call was abandoned".to_owned()),
    }
}

impl HostBridge for HostLink {
    fn call(&self, name: String, args: String) -> Result<HostFuture, String> {
        if name.is_empty() || name.encode_utf16().count() > NAME_LENGTH {
            return Err(format!(
                "Host function names must be 1..{NAME_LENGTH} UTF-16 code units"
            ));
        }
        let args = host_arguments(args)?;
        let metered = name != JOURNAL_READ;
        if metered {
            if self.calls.get() >= HOST_CALLS {
                return Err(format!("Sandbox execution exceeds {HOST_CALLS} host calls"));
            }
            self.calls.set(self.calls.get() + 1);
        }
        let seq = self.next_seq();
        let entry = self.entry.clone();
        let outbox = self.outbox.clone();
        let slots = self.slots.clone();
        let generation = self.generation;
        Ok(Box::pin(async move {
            let _slot = slots
                .acquire_owned()
                .await
                .map_err(|_| "host call slots closed".to_owned())?;
            let receiver = entry
                .await_result(seq)
                .ok_or_else(|| "Sandbox execution is stopping".to_owned())?;
            send_host_call(&outbox, generation, &entry, seq, name, args);
            let outcome = receiver.await;
            settle(
                outcome,
                ResultReceipt {
                    outbox,
                    generation,
                    handle: entry.handle.clone(),
                    seq,
                },
            )
        }))
    }

    fn inline_batch(&self, args: String) -> Result<HostText, String> {
        let args = host_arguments(args)?;
        let seq = self.next_seq();
        let receiver = self
            .entry
            .await_result(seq)
            .ok_or_else(|| "Sandbox execution is stopping".to_owned())?;
        self.lease.park_for_inline();
        send_host_call(
            &self.outbox,
            self.generation,
            &self.entry,
            seq,
            "inlineBatch".to_owned(),
            args,
        );
        // This synchronous bridge cannot yield back to the enclosing Tokio task to renew its budget.
        let outcome = block_on(tokio::task::unconstrained(receiver));
        self.entry.inline_settlement_finished();
        if !self.lease.resume_after_inline() {
            return Err("Sandbox execution is stopping".to_owned());
        }
        settle(
            outcome,
            ResultReceipt {
                outbox: self.outbox.clone(),
                generation: self.generation,
                handle: self.entry.handle.clone(),
                seq,
            },
        )
    }
}

pub struct Executor {
    pub generation: u32,
    pub user_tier: bool,
    pub snapshot: Arc<Snapshot>,
    pub outbox: Outbox,
    pub cpu: Arc<LaneSlots>,
    code_cache: Arc<CodeCache>,
    tokio: tokio::runtime::Runtime,
}

fn bounded(mut message: String) -> String {
    truncate_utf8(&mut message, MESSAGE_BYTES);
    message
}

impl Executor {
    pub fn new(
        generation: u32,
        user_tier: bool,
        snapshot: Arc<Snapshot>,
        outbox: Outbox,
        cpu: Arc<LaneSlots>,
        code_cache: Arc<CodeCache>,
    ) -> Self {
        let tokio = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("tokio runtime");
        Self {
            generation,
            user_tier,
            snapshot,
            outbox,
            cpu,
            code_cache,
            tokio,
        }
    }

    pub fn block_on<F: Future>(&self, future: F) -> F::Output {
        self.tokio.block_on(future)
    }

    pub fn execute(&self, run: &Run, entry: &Arc<Entry>) -> Finished {
        let digest = sha256::hex(run.module.source.as_bytes());
        if digest != run.module.sha256 {
            return Outcome::Failed {
                phase: Phase::Integrity,
                message: "module source does not match its sha256".to_owned(),
            }
            .without_run();
        }
        let _enter = self.tokio.enter();
        let budget = Arc::new(ArrayBufferBudget {
            used: AtomicUsize::new(0),
            refused: AtomicBool::new(false),
            peak: AtomicUsize::new(0),
            limit: run.limits.external_bytes as usize,
        });
        let peak = PeakMemory::default();
        // SAFETY: the vtable matches ArrayBufferBudget and the Arc is released by drop_budget.
        let allocator =
            unsafe { v8::new_rust_allocator(Arc::into_raw(budget.clone()), &ALLOCATOR) };
        let params = v8::CreateParams::default()
            .heap_limits(0, run.limits.heap_bytes as usize)
            .array_buffer_allocator(allocator.make_shared());
        let specifier = ModuleSpecifier::parse(&format!("ryot-module:/{}.js", run.module.sha256))
            .expect("module specifier");
        let rejection = ResolutionRejection::default();
        let console = Rc::new(RefCell::new(ConsoleCollector::default()));
        let creation = self.block_on(self.cpu.acquire(run.lane));
        let creation_wait = creation.waited();
        let runtime = JsRuntime::try_new(RuntimeOptions {
            startup_snapshot: Some(self.snapshot.bytes),
            extensions: vec![ryot::init()],
            module_loader: Some(Rc::new(ExecutionLoader {
                snapshot: self.snapshot.clone(),
                module: specifier.clone(),
                sha256: digest,
                source: RefCell::new(Some(run.module.source.clone())),
                code_cache: self.code_cache.clone(),
                rejection: rejection.clone(),
            })),
            create_params: Some(params),
            ..Default::default()
        });
        drop(creation);
        let mut runtime = match runtime {
            Ok(runtime) => runtime,
            Err(error) => {
                return Outcome::Failed {
                    phase: Phase::Evaluation,
                    message: bounded(error.to_string()),
                }
                .without_run();
            }
        };
        runtime
            .v8_isolate()
            .set_allow_wasm_code_generation_callback(deny_wasm);
        runtime.v8_isolate().set_oom_error_handler(out_of_memory);
        runtime.v8_isolate().add_gc_prologue_callback(
            sample_before_collection,
            std::ptr::from_ref(&peak).cast_mut().cast(),
            v8::GCType::kGCTypeAll,
        );
        {
            let entry = entry.clone();
            let budget = budget.clone();
            let heap = run.limits.heap_bytes;
            let extensions = Cell::new(0);
            runtime.add_near_heap_limit_callback(move |current, _initial| {
                // V8 also gives up here when collecting garbage freed no room for a buffer.
                match budget.exhausted() {
                    Some(message) => entry.exceed(LimitKind::External, message),
                    None => entry.exceed(
                        LimitKind::Heap,
                        format!("heap limit of {heap} bytes exceeded"),
                    ),
                }
                if extensions.get() == HEAP_EXTENSIONS {
                    return current;
                }
                extensions.set(extensions.get() + 1);
                current + HEAP_HEADROOM
            });
        }
        let lease = CpuLease::new(entry.clone(), self.cpu.clone(), run.lane, creation_wait);
        {
            let state = runtime.op_state();
            let mut state = state.borrow_mut();
            state.put(ConsoleSinkHandle(console.clone()));
            state.put(ExecutionClock(Instant::now()));
            state.put(rejection);
            state.put(Bridge(Rc::new(HostLink {
                entry: entry.clone(),
                lease: lease.clone(),
                outbox: self.outbox.clone(),
                generation: self.generation,
                next: Cell::new(1),
                calls: Cell::new(0),
                slots: Arc::new(Semaphore::new(CONCURRENT_HOST_CALLS)),
            })));
        }
        {
            let clock = ThreadClock::current();
            let mut state = entry.state();
            state.isolate = Some(runtime.v8_isolate().thread_safe_handle());
            state.meter = Some(Meter {
                clock,
                cpu_start: clock.elapsed(),
                started: Instant::now(),
                paused: Default::default(),
                paused_since: None,
            });
            if state.stopping.is_some() {
                state.terminate_isolate();
            }
        }

        let input = run.input.get().to_owned();
        let user_tier = self.user_tier;
        let result = self.block_on(Admitted::new(lease.clone(), async {
            tokio::select! {
                biased;
                result = drive(&mut runtime, user_tier, &specifier, input) => Some(result),
                () = entry.abort.notified() => None,
            }
        }));

        let console = std::mem::take(&mut *console.borrow_mut()).into_console();
        peak.sample(runtime.v8_isolate());
        {
            let mut state = entry.state();
            state.finished = true;
            state.isolate = None;
        }
        drop(runtime);
        let interrupt = entry.state().interrupt.take();
        if let Some(pointer) = interrupt {
            // SAFETY: the interrupt never ran, so this is the only owner of the leaked Arc.
            unsafe { drop(Arc::from_raw(pointer as *const Entry)) };
        }

        let state = entry.state();
        let outcome = match state.stopping.as_ref().map(|stopping| &stopping.cause) {
            Some(StopCause::Cancelled) => Outcome::Cancelled,
            Some(StopCause::Limit { kind, message }) => Outcome::Limit {
                limit: *kind,
                message: message.clone(),
            },
            None if let Some(message) = budget.exhausted() => Outcome::Limit {
                limit: LimitKind::External,
                message,
            },
            None => match result {
                Some(Ok(value)) if value.len() > RESULT_BYTES => Outcome::Failed {
                    phase: Phase::Result,
                    message: format!("result exceeds {RESULT_BYTES} bytes"),
                },
                Some(Ok(value)) => match RawValue::from_string(value) {
                    Ok(value) => Outcome::Completed { value },
                    Err(error) => Outcome::Failed {
                        phase: Phase::Result,
                        message: error.to_string(),
                    },
                },
                Some(Err((phase, message))) => Outcome::Failed {
                    phase,
                    message: bounded(message),
                },
                None => Outcome::Failed {
                    phase: Phase::Execution,
                    message: "execution was stopped".to_owned(),
                },
            },
        };
        let usage = Usage {
            heap_bytes: peak.heap.load(Ordering::SeqCst) as u64,
            external_bytes: peak
                .external
                .load(Ordering::SeqCst)
                .max(budget.peak.load(Ordering::SeqCst)) as u64,
            cpu_wait_ms: lease.waited_ms(),
        };
        (outcome, console, usage)
    }
}

async fn drive(
    runtime: &mut JsRuntime,
    user_tier: bool,
    specifier: &ModuleSpecifier,
    input: String,
) -> Result<String, (Phase, String)> {
    let start = runtime
        .execute_script(
            "ryot:lockdown",
            format!("globalThis.__ryotLockdown({user_tier})"),
        )
        .map_err(|error| (Phase::Evaluation, error.to_string()))?;
    let (start, arguments) = {
        deno_core::scope!(scope, runtime);
        let start = v8::Local::new(scope, start);
        let start = v8::Local::<v8::Function>::try_from(start).map_err(|_| {
            (
                Phase::Evaluation,
                "sandbox bootstrap is unavailable".to_owned(),
            )
        })?;
        let specifier: v8::Local<v8::Value> = v8::String::new(scope, specifier.as_str())
            .expect("module specifier")
            .into();
        let input: v8::Local<v8::Value> = v8::String::new(scope, &input)
            .ok_or_else(|| (Phase::Execution, "input is too large".to_owned()))?
            .into();
        (
            v8::Global::new(scope, start),
            [
                v8::Global::new(scope, specifier),
                v8::Global::new(scope, input),
            ],
        )
    };
    let call = runtime.call_with_args(&start, &arguments);
    let value = runtime
        .with_event_loop_promise(Box::pin(call), PollEventLoopOptions::default())
        .await
        .map_err(|error| (Phase::Execution, error.to_string()))?;
    deno_core::scope!(scope, runtime);
    let value = v8::Local::new(scope, value);
    let text = v8::Local::<v8::String>::try_from(value)
        .ok()
        .filter(|text| text.length() <= RESULT_BYTES + 1)
        .ok_or_else(|| {
            (
                Phase::Execution,
                "sandbox bootstrap returned no result".to_owned(),
            )
        })?;
    completion(text.utf8_length(scope), || text.to_rust_string_lossy(scope))
}

/// Converts the bootstrap's status-prefixed result after checking its UTF-8 size, so an oversized
/// string is rejected before Rust copies it and the accepted one is copied once.
fn completion(
    utf8_length: usize,
    materialize: impl FnOnce() -> String,
) -> Result<String, (Phase, String)> {
    if utf8_length > RESULT_BYTES + 1 {
        return Err((
            Phase::Result,
            format!("result exceeds {RESULT_BYTES} bytes"),
        ));
    }
    let mut text = materialize();
    let status = text.chars().next();
    text.drain(..status.map_or(0, char::len_utf8));
    match status {
        Some('c') => Ok(text),
        Some('d') => Err((Phase::Resolution, text)),
        Some('e') => Err((Phase::Evaluation, text)),
        Some('r') => Err((Phase::Result, text)),
        _ => Err((Phase::Execution, text)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_link_name_length_uses_utf16_code_units() {
        let entry = Arc::new(Entry::new(
            "host-call-name-length".to_owned(),
            crate::protocol::Limits::minimal(),
        ));
        let host = HostLink {
            lease: CpuLease::new(
                entry.clone(),
                LaneSlots::new(1),
                crate::protocol::Lane::Interactive,
                std::time::Duration::ZERO,
            ),
            entry,
            outbox: Outbox::default(),
            generation: 1,
            next: Cell::new(1),
            calls: Cell::new(0),
            slots: Arc::new(Semaphore::new(CONCURRENT_HOST_CALLS)),
        };

        assert!(host.call("😀".repeat(64), "null".to_owned()).is_ok());
        assert!(matches!(
            host.call("😀".repeat(65), "null".to_owned()),
            Err(message) if message == "Host function names must be 1..128 UTF-16 code units"
        ));
    }

    #[test]
    fn done_text_is_measured_before_materialization() {
        let characters = RESULT_BYTES / 3;
        let fits = format!("c{}", "€".repeat(characters));
        assert_eq!(
            completion(fits.len(), || fits.clone()).map(|text| text.len()),
            Ok(3 * characters)
        );
        assert_eq!(
            completion(1 + 3 * (characters + 1), || unreachable!(
                "oversized text was copied"
            )),
            Err((
                Phase::Result,
                format!("result exceeds {RESULT_BYTES} bytes")
            ))
        );
    }

    #[test]
    fn worker_panic_reports_the_execution_and_ends_the_process() {
        if std::env::var_os("RYOT_WORKER_PANIC_PROBE").is_some() {
            abort_on_panic();
            set_escalation(|handle| {
                let fatal = Outbound::Fatal {
                    generation: 1,
                    handle: handle.to_owned(),
                };
                println!(
                    "{}",
                    String::from_utf8(crate::protocol::encode_outbound(&fatal)).expect("fatal")
                );
                std::process::exit(crate::server::EXIT_ESCALATED);
            });
            std::thread::spawn(|| {
                RUNNING.with(|running| *running.borrow_mut() = Some("panic-run".to_owned()));
                panic!("worker panic probe");
            })
            .join()
            .expect("worker must end the process");
            return;
        }
        let output = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args([
                "--exact",
                "execute::tests::worker_panic_reports_the_execution_and_ends_the_process",
                "--nocapture",
            ])
            .env("RYOT_WORKER_PANIC_PROBE", "1")
            .output()
            .expect("panic probe");
        assert_eq!(output.status.code(), Some(crate::server::EXIT_ESCALATED));
        let stdout = String::from_utf8_lossy(&output.stdout);
        let fatal = stdout
            .lines()
            .find_map(|line| crate::protocol::decode_outbound(line.as_bytes()).ok())
            .expect("fatal frame");
        assert!(
            matches!(fatal, Outbound::Fatal { generation: 1, handle } if handle == "panic-run")
        );
        assert!(String::from_utf8_lossy(&output.stderr).contains("worker panic probe"));
    }
}
