# Docs

The documentation site, built with Astro Starlight. Pages live in `src/content/docs`.

`check` runs `tooling/check-phrases.ts`, which rejects filler phrases such as "simply", "out of the
box" and "This page covers" in page prose, ignoring fenced and inline code. Its `EXCEPTIONS` map lets
a page quote a phrase it names, such as the copy guide.
