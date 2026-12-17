Full reference: [RELEASE-NOTES.md](RELEASE-NOTES.md).

# Release notes — short version

## Unreleased (prepared 2026-12-17)

You can now choose Qwen4-35B-A3B as the model. Bonsai `q1mtp` stays the default. Start with "Update".

### Update

1. Run `git pull`.
   You get the new code.
2. Run `./UP --build`.
   You get the new images. The server image carries new patches.

Keep Bonsai: you need to change nothing. The default variant and every existing setting are unchanged.

If you ran a plain `./UP` instead, the old server image starts. It does not know `qwen4`.
The server then keeps restarting with "NERD_MODEL_VARIANT must be q1, q2 or q1mtp".
Run `./UP --build` to fix it.

### Try Qwen4

You need 24 GiB of RAM or more for the model (32+ better).
The model's 32 GB of disk come on top of the ~22 GB of a first build.
8 GB of VRAM is enough at 64K, with the default `NERD_MOE_CPU=auto`.

1. If you have not run `./UP --build` since `git pull`, run it.
2. If you use WSL2, raise `memory=` under `[wsl2]` in `.wslconfig`.
   With 25 GB it ran.
3. Put `NERD_MODEL_VARIANT=qwen4` in `.env`.
   The next `./UP` serves Qwen4.
4. Run `tools/check-prerequisites.sh`. `./UP` does not run it.
   It prints one row per need: OK, WARN or MISSING. It changes nothing.
5. If it reports `vram` as MISSING, put `NERD_MOE_CPU=99` in `.env`.
   This keeps every layer's experts in host RAM: about 5.8 GB of VRAM at 64K.
6. Run `./UP`.
   The first start downloads 32 GB (20.5 GB and 11.5 GB) and checks both.

### Go back to Bonsai

1. Remove the `NERD_MODEL_VARIANT=qwen4` line from `.env`.
   The default variant applies again.
2. Run `./UP`.
   It replaces the server's container, because its settings changed.
   The Qwen4 files stay in the models volume.

### How Qwen4 compares with Bonsai `q1mtp`

Measured against Bonsai; the benchmarks paired on the same items:

- Aider Polyglot, 60 exercises: 30.0 % solved against 11.7 %.
- BFCL tool calling: 80.5 % against 87.9 %.
  Where several tool calls are asked at once, Qwen4 calls them one at a time.
- IFEval: 78.0 % against 79.1 %, no significant difference.
- On an 8 GB laptop card: 22-25 tokens per second after short prompts, against 43-49.
  At 56K: 21 against 24.5.
- Finding a function in Rust code from a description of its behaviour: 79 of 80 found, up to about
  950K tokens of code. This is the easy end of long-context quality. Reasoning over the whole context
  was not measured.

### Other changes

- The plan step is stricter when a task has a judging section.
  plan-lint errs on a judged part with no marked item, or with only checks that do not run the program.
- On unified memory (GB10), `tools/check-prerequisites.sh` now compares the need with `MemAvailable`.
  Before, it always said OK there.
  A shortfall does not stop the start, but it risks freezing the machine.
- The Qwen4 option has not been tested on a Mac.

*Checked against the full reference: 2026-12-17.*
