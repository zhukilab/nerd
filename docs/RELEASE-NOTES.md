# Release notes

Newest first. Each release names the range of commits it covers; earlier history is in `git log`.
A shorter version for people: [RELEASE-NOTES-human.md](RELEASE-NOTES-human.md).

## Unreleased (prepared 2026-12-17)

Range: GitHub `000e007..` (the commits after the 2026-11-26 release).

### New

- **`NERD_MODEL_VARIANT=qwen4`: Qwen4-35B-A3B as an option next to Bonsai.** A mixture of experts
  (35B weights, 3B active per token), unsloth's `UD-IQ4_XS` GGUF in two parts, 32 GB, pinned by
  revision, size and sha256 of each part (`container/model.sh`). Served as `qwen4-35b-a3b`. Bonsai
  `q1mtp` stays the default.
  - On a card under 24 GB the expert weights stay in host RAM and the experts in use are cached on the
    GPU: `--n-cpu-moe`, `--moe-cache-mib`, and Qwen4's n-gram embedding table (`per_layer_token_embd`)
    in RAM. Measured at 64K context, one slot: 5824 MiB of VRAM on an 8 GB laptop card.
  - From 24 GB of VRAM, and on unified memory (DGX Spark GB10, where `nvidia-smi` reports no total),
    everything goes on the GPU: ~20 GB at 64K.
  - Its native context is 1,048,576 tokens. The KV cache is small (full attention in one layer of four):
    about 5.5 KB per token with `q4_0`. Measured on a GB10 with everything on the GPU and a 1M context:
    ~46 GB of unified memory.
- **New settings** (`docs/SETTINGS.md`), both read only by a MoE variant:
  - `NERD_MOE_CPU` (default `auto`): how many layers keep their expert weights in host RAM. `auto`: all
    (99) on a card under 24 GB, none (0) from 24 GB or on unified memory or for the Mac's own server;
    `0`: all on the GPU; a number: that many layers. A value that is not a number falls back to 99.
  - `NERD_MOE_CACHE` (default `2800`): the GPU cache for the experts in use, in MiB. 1500 measured ~25 %
    slower generation on an 8 GB card.
- **Our patches on top of the llama.cpp fork** (`container/llama-patches/`, applied by the image and by
  `tools/llama-host.sh`):
  - `0001`: the `qwen4` pre-tokenizer (as upstream llama.cpp: the qwen35 pre-tokenizer, merges ignored).
    Without it the fork refuses to load Qwen4 ("unknown pre-tokenizer type").
  - `0002`: with `LLAMA_PARALLEL_TOOL_CALLS=1` in the server's environment, `parallel_tool_calls`
    defaults to true when a request does not send it. `container/model.sh` sets it for `qwen4` only:
    its chat template is detected as unable to do parallel calls, and the server then kept only the
    first of several calls the model wrote. Other models are unchanged.
  - The image's `/opt/llama/REF` is now one line: the fork commit, `+` the first 12 hex digits of the
    sha256 of the patches. `tools/llama-host.sh` rebuilds when that changes and restarts a server it
    started from an older build.
- **Split GGUF files**: a `*-00001-of-NNNNN.gguf` downloads every part, each checked against its own
  sha256 (pinned for a variant; for `NERD_MODEL_GGUF=hf:…`, what Hugging Face publishes). A split file
  given as a name already in the models volume needs all its parts there, or the server refuses to start.
- **Plan step and judging** (headless runs with a task that has a judging section):
  - The task's "how it will be judged" section is cut into parts J1…Jn. The plan prompt lists them and
    asks for `judged: Jn` on plan items. plan-lint errs on a part with no marked item, with only checks
    that do not run the program (a form checker, a build, a check that cannot fail), or, for a part
    about many games or runs, with no check over many runs. Tasks without such a section are unchanged.
  - plan-lint: a checker or a build piped into `grep`/`tail` loses its exit code — an error (none when
    the command sets `pipefail`); `grep` for a word printed at any outcome — an error after a program, a
    warning after text.
  - A plan reply without `PLAN` and `DONE WHEN` is asked again (reasoning off for that request); then
    the plan plan-lint sent back is kept with its findings; with none, nothing is saved and, in the
    `ralph` mode, the run ends NOT DONE before any round. `./program args` counts as running the program.
- **`tools/check-prerequisites.sh`**:
  - on unified memory (GB10) the need is compared with `MemAvailable`: MISSING below the model and
    context need, WARN below that plus the prompt cache plus 2 GiB. A shortfall does not stop the start;
    it risks freezing the machine. Before, the check always said OK there.
  - the memory estimate counts `NERD_SLOTS`.
  - `qwen4`: its VRAM need (experts in RAM: ~4.4 GB plus context; all on the GPU: ~18.5 GB plus
    context) and a WARN under 24 GiB of RAM: its 32 GB of weights are mapped from the models volume.

### What to do when updating

- **Rebuild the images: `./UP --build`** after `git pull`. A plain `./UP` builds an image only when it is
  missing, so it would start the old server image, which does not know `qwen4` (the server then keeps
  restarting with "NERD_MODEL_VARIANT must be q1, q2 or q1mtp"). The server image also carries the new
  patches.
- Nothing to change to keep Bonsai: the default variant and every existing setting are unchanged.
- **To try Qwen4**: `NERD_MODEL_VARIANT=qwen4` in `.env`, then `./UP` (once the images are rebuilt with
  `./UP --build` as above).
  - The first start downloads 32 GB (20.5 GB and 11.5 GB) into the models volume and checks both.
  - Host RAM: 24 GiB or more for the model (32+ better). Under WSL2 raise `memory=` under `[wsl2]` in
    `.wslconfig`; with 25 GB it ran.
  - VRAM: 8 GB is enough at 64K (the default context, `NERD_CTX=65536`) with the default
    `NERD_MOE_CPU=auto`.
  - Disk: the 32 GB of the model come on top of the ~22 GB of a first build; `tools/check-prerequisites.sh`
    counts them until the second part is in the models volume.
  - Check the machine before the first `./UP` with Qwen4: `tools/check-prerequisites.sh` (`./UP` does not run it; it
    reads `.env`, changes nothing, prints one row per need: OK, WARN or MISSING). If it reports `vram` as
    MISSING, `NERD_MOE_CPU=99` in `.env` keeps every layer's
    experts in host RAM (~5.8 GB of VRAM at 64K).
  - `NERD_MTP=on` is accepted with `qwen4` (it carries an MTP head); the default `auto` leaves it off.
  - Back to Bonsai: remove the `NERD_MODEL_VARIANT=qwen4` line (or set another variant) and run `./UP`;
    it replaces the server's container when its settings changed. The Qwen4 files stay in the models
    volume.

### Known limits and measurements (Qwen4 against Bonsai `q1mtp`)

- **Speed on an 8 GB laptop card, 64K context, experts in RAM**: generation 22-25 tokens/s after short
  prompts (q1mtp 43-49), 21 at 56K (q1mtp 24.5); prompt processing at 56K 392 tokens/s (q1mtp 251).
- **Speed on a GB10, all on the GPU, `q4_0` KV**: generation 55 tokens/s at 30K, 35 at 246K, 16 at
  928K; with `NERD_MTP=on` (two drafted tokens) 76, 38 and 18. Prompt processing 1840 → 400 tokens/s
  from 30K to 928K: a 928K prompt waits ~40 minutes before the answer.
- **Standard benchmarks** (temperature 0, reasoning off, paired on the same items):
  - BFCL tool calling (1498 items): 80.5 % against 87.9 %. Qwen4 calls tools one at a time where several
    are asked at once (BFCL `parallel` 67.5 % against 91 %).
  - IFEval prompt-strict (541): 78.0 % against 79.1 %, no significant difference.
  - Aider Polyglot, 60 exercises, pass@2: 30.0 % against 11.7 % (exact McNemar p = 0.007).
- **Long-context retrieval in Rust code** (find a function in a real repository from a description of its
  behaviour, up to ~950K tokens of code): 79 of 80 found; the one miss at 512K with reasoning off. This is
  the easy end of long-context quality; reasoning over the whole context was not measured.
- **Reasoning**: Qwen4's template writes the reasoning mode into the system prompt. Changing it between
  requests makes the server process the whole prompt again; within one mode the prompt cache is reused
  (a next turn processes only its new tokens).
- **With the MTP head on, outputs are not identical to those without it**: each configuration is
  deterministic, but greedy text diverges after 20-30 tokens and token log-probabilities differ (up to
  0.18 for the chosen token). Compare verifier scores within one configuration.
- **The agent on Qwen4** (through `./UP --build`, a GB10): a small Rust command-line task with a judging
  section was done in 274 s, all five Done when checks passing in a clean clone; again with the verifier
  on (`NERD_VERIFY_N=3`) in 945 s, also all passing. Two runs: whether the verifier helps with Qwen4 is
  not measured.
- **Server through the image's entrypoint on an 8 GB laptop card**: `NERD_MOE_CPU=auto` chose all experts
  in host RAM, 5824 MiB of VRAM, generation 29.6 tokens/s after a 4.5K prompt.
- The Qwen4 option has not been tested on a Mac (`NERD_LLAMA=host`, `mlx`).
