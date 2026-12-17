#!/usr/bin/env bash
# Can this machine run nerd? One pass over everything, one table:
#   OK       fine
#   WARN     works, but read the hint (slow, tight, unchecked)
#   MISSING  ./UP will fail until this is fixed; the hint says how
# Exit 0 when nothing is MISSING, 1 otherwise. Reads .env (env.example): variant,
# context, NERD_SLOTS, NERD_MTP, NERD_MOE_CPU, NERD_CACHE_RAM, ports. Changes nothing.
#
#   tools/check-prerequisites.sh            the check
#   tools/check-prerequisites.sh --offline  skip the network checks
set -uo pipefail
# shellcheck source=tools/lib.sh
. "$(dirname "$0")/lib.sh"

offline=0
for a in "$@"; do
  case "$a" in
    --offline) offline=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument '$a' (--offline)" >&2; exit 2 ;;
  esac
done

nerd_load_env
nerd_settings

missing=0 warn=0
row() {
  # row STATUS ITEM DETAIL [HINT]
  printf '%-8s %-16s %s\n' "$1" "$2" "$3"
  [ -n "${4:-}" ] && printf '%-8s %-16s -> %s\n' "" "" "$4"
  case "$1" in MISSING) missing=$((missing + 1)) ;; WARN) warn=$((warn + 1)) ;; esac
  return 0
}

printf '%-8s %-16s %s\n' STATUS ITEM DETAIL
printf '%-8s %-16s %s\n' ------ ---- ------

# --- OS and CPU architecture -------------------------------------------------
os=$(uname -s) arch=$(uname -m) wsl=0
grep -qi microsoft /proc/version 2>/dev/null && wsl=1
pretty=$( (. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-}") )
if [ "$os" = Darwin ]; then
  if [ "$arch" = arm64 ]; then row OK os "macOS $(sw_vers -productVersion 2>/dev/null) $arch (llama-server on the host with Metal, docs/MACOS.md)"
  else row MISSING os "macOS $arch" "only Apple silicon Macs: an Intel Mac has no Metal GPU fast enough for the model"; fi
  nerd_no_gpu || row MISSING llama-mode "NERD_LLAMA=$NERD_LLAMA" "on macOS the server must run on the host: NERD_LLAMA=host (or unset), or mlx; or remote, on another machine; or provider"
  bv=${BASH_VERSINFO[0]}
  [ "$bv" -ge 4 ] || row MISSING bash "bash $BASH_VERSION (macOS ships 3.2)" "brew install bash (./UP and ./STATUS need bash 4+, first in PATH)"
elif [ "$os" != Linux ]; then
  row MISSING os "$os $arch" "nerd runs on Linux (or Windows through WSL2), or macOS on Apple silicon; see docs/INSTALL.md"
else
  case "$arch" in
    x86_64|aarch64) row OK os "${pretty:-Linux} $arch$([ $wsl = 1 ] && echo ', WSL2')" ;;
    *) row MISSING os "$pretty $arch" "only x86_64 and aarch64 are supported" ;;
  esac
fi

# --- WSL settings (/etc/wsl.conf, read when the distribution starts) ------------
if [ $wsl = 1 ]; then
  restart="restart the distribution, in Windows: wsl --terminate ${WSL_DISTRO_NAME:-<distribution>}"
  fix="tools/install-prerequisites.sh --yes (sets it in /etc/wsl.conf), then $restart"
  if [ "$(nerd_wsl_conf_get /etc/wsl.conf boot systemd)" != true ]; then
    row MISSING wsl-systemd "[boot] systemd is not true: docker does not start with the distribution" "$fix"
  elif [ ! -d /run/systemd/system ]; then
    row MISSING wsl-systemd "set in /etc/wsl.conf, not running yet" "$restart (still not: wsl --shutdown)"
  else
    row OK wsl-systemd "systemd runs"
  fi
  wp=$(nerd_wsl_windows_path)
  if [ "$(nerd_wsl_conf_get /etc/wsl.conf interop appendWindowsPath)" != false ]; then
    row MISSING wsl-path "[interop] appendWindowsPath is not false: Windows programs ($wp PATH entries) can stand in for this distribution's, e.g. Docker Desktop's docker" "$fix"
  elif [ "$wp" != 0 ]; then
    row MISSING wsl-path "appendWindowsPath = false set, $wp Windows PATH entries still there" "$restart"
  else
    row OK wsl-path "no Windows PATH"
  fi
fi

# --- tools the scripts use ------------------------------------------------------
for t in git curl; do
  if command -v "$t" >/dev/null 2>&1; then row OK "$t" "$(command -v "$t")"
  else row MISSING "$t" "not found" "sudo apt-get install $t (or your OS's package)"; fi
done

# --- docker ---------------------------------------------------------------------
docker_ok=0
desktop=$(nerd_desktop_docker)
if ! command -v docker >/dev/null 2>&1; then
  row MISSING docker "not installed" "tools/install-prerequisites.sh (Docker Engine from docker.com)"
elif [ "$desktop" = windows ]; then
  row MISSING docker "only Docker Desktop's on Windows ($(command -v docker)), none in this distribution" "tools/install-prerequisites.sh --yes (Docker Engine inside WSL, docs/INSTALL.md)"
else
  ver=$(docker version --format '{{.Client.Version}}' 2>/dev/null)
  if out=$(docker info 2>&1 >/dev/null); then
    docker_ok=1
    sver=$(docker version --format '{{.Server.Version}}' 2>/dev/null)
    row OK docker "client ${ver:-?}, engine ${sver:-?}, usable by $(id -un)"
  elif grep -qi 'permission denied' <<< "$out"; then
    row MISSING docker "client ${ver:-?}; $(id -un) may not use the daemon" "sudo usermod -aG docker $(id -un), then log in again (the docker group is root-equivalent)"
  else
    row MISSING docker "client ${ver:-?}; daemon not reachable" "sudo systemctl enable --now docker (or: sudo service docker start)"
  fi
  # The Dockerfile uses RUN --mount, which needs BuildKit (the buildx plugin).
  if docker buildx version >/dev/null 2>&1; then
    row OK buildx "$(docker buildx version 2>/dev/null | awk '{print $2}')"
  else
    row MISSING buildx "docker buildx plugin not found (BuildKit is needed to build)" "sudo apt-get install docker-buildx-plugin (Docker's repo) or tools/install-prerequisites.sh"
  fi
  # ./UP runs docker compose (decision 0012); compose.netns.yaml uses !reset (2.24).
  cv=$(docker compose version --short 2>/dev/null || true)
  if [ -z "$cv" ]; then
    row MISSING compose "docker compose (v2) not found" "sudo apt-get install docker-compose-plugin (Docker's repo) or tools/install-prerequisites.sh"
  elif nerd_ver_ge "${cv#v}" 2.24; then
    row OK compose "$cv"
  else
    row MISSING compose "docker compose $cv, 2.24 or newer needed" "sudo apt-get install --only-upgrade docker-compose-plugin"
  fi
fi

# Memory llama-server needs for the variant, context and slots, in MiB (KV cache q4_0). Measured: Q1 ~5.8 GiB
# plus ~23 KiB per token of context (6.5 GiB at 32K, 7.2 GiB at 64K, one slot); Q2's weights are 6.7 GiB alone;
# the MTP head ~750 MiB more when used (8 GB card under WSL, 64K: 8005 against 7252 MiB; q1mtp with NERD_MTP=off
# measures as q1, 7176 MiB both, GB10). Each slot beyond the first: ~134 MiB, ~290 MiB with MTP (a draft context
# per slot; DGX Spark, 4 x 16K: 7513 and 8853 MiB, ticket 1449), budgeted as 150 and 300.
# qwen4 (MoE, ticket 1736): with its experts in host RAM 5824 MiB at 64K on an 8 GB card (base ~4350); all on
# the GPU ~20 GB at 64K (GB10, q8_0 KV), budgeted as base 18500. NERD_MOE_CPU=auto means in RAM under 24 GB.
llama_need_mib() {
  local base=5900 slot=150 slots=${NERD_SLOTS:-1} moe=${NERD_MOE_CPU:-auto}
  [[ "$slots" =~ ^[1-9][0-9]*$ ]] || slots=1
  [ "$NERD_MODEL_VARIANT" = q2 ] && base=7200
  if [ "$NERD_MODEL_VARIANT" = qwen4 ]; then
    # auto: no card memory known here means unified memory (GB10, a Mac), where the server keeps it all on the GPU
    if [ "$moe" = auto ]; then { [ -z "$vram_mib" ] || [ "$vram_mib" -ge 24000 ]; } && moe=0; fi
    if [ "$moe" = 0 ]; then base=18500; else base=4350; fi
  fi
  case "${NERD_MTP:-auto}:$NERD_MODEL_VARIANT" in on:*|auto:q1mtp) base=$((base + 750)) slot=300 ;; esac
  echo $(( base + NERD_CTX * 23 / 1024 + (slots - 1) * slot ))
}

# --- the server on the host (NERD_LLAMA=host or mlx) -------------------------------
gpu_ok=0 vram_mib="" cc=""
if [ "$NERD_LLAMA" = mlx ]; then
  # mlx-vlm's server in a venv (tools/mlx-host.sh): Python 3.12 or 3.13.
  if py=$("$NERD_ROOT/tools/mlx-host.sh" python 2>/dev/null); then row OK python "$py (for tools/mlx-host.sh)"
  else row MISSING python "no Python 3.12 or 3.13" "brew install python@3.13 (or set NERD_MLX_PYTHON in .env)"; fi
  if nerd_host_llama_up; then row OK mlx-host "a server answers on 127.0.0.1:$NERD_LLAMA_PORT"
  else row WARN mlx-host "not running" "./UP installs mlx-vlm, downloads the model and starts it"; fi
  # Unified memory: Bonsai 2 in MLX is 8.6 GB on disk (the vision tower is
  # loaded too), plus its cache, which grows with the conversation.
  need_mib=$(( 9500 + NERD_CTX * 23 / 1024 ))
  mem=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
  gpu_mib=$(( mem / 1024 / 1024 * 2 / 3 ))
  if [ "$gpu_mib" -gt 0 ] && [ "$need_mib" -gt "$gpu_mib" ]; then
    row MISSING memory "MLX Bonsai 2 at context $NERD_CTX needs about $need_mib MiB; the GPU may use about $gpu_mib" "a Mac with more memory, or NERD_CTX=32768 in .env"
  elif [ "$gpu_mib" -gt 0 ]; then
    row OK memory "MLX Bonsai 2 at context $NERD_CTX needs about $need_mib MiB of about $gpu_mib the GPU may use"
  fi
elif [ "$NERD_LLAMA" = host ]; then
  for t in cmake c++; do
    if command -v "$t" >/dev/null 2>&1; then row OK "$t" "$(command -v "$t") (to build llama-server)"
    else row MISSING "$t" "not found (tools/llama-host.sh build needs it)" "macOS: xcode-select --install; brew install cmake"; fi
  done
  hd=${NERD_HOST_DIR:-$HOME/.nerd}
  if nerd_host_llama_up; then row OK llama-host "a llama-server answers on 127.0.0.1:$NERD_LLAMA_PORT"
  elif [ -x "$hd/llama.cpp/build/bin/llama-server" ]; then row WARN llama-host "built, not running" "./UP starts it"
  else row WARN llama-host "not built yet" "./UP builds it, downloads the model and starts it"; fi
  # Unified memory: the model and its KV cache come out of RAM, and macOS lets
  # the GPU have about two thirds of it.
  need_mib=$(llama_need_mib)
  mem=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
  gpu_mib=$(( mem / 1024 / 1024 * 2 / 3 ))
  if [ "$gpu_mib" -gt 0 ] && [ "$need_mib" -gt "$gpu_mib" ]; then
    row MISSING memory "$NERD_MODEL_VARIANT at context $NERD_CTX needs about $need_mib MiB; the GPU may use about $gpu_mib" "NERD_CTX=32768 in .env, or NERD_MODEL_VARIANT=q1"
  elif [ "$gpu_mib" -gt 0 ]; then
    row OK memory "$NERD_MODEL_VARIANT at context $NERD_CTX needs about $need_mib MiB of about $gpu_mib the GPU may use"
  fi
elif ! command -v nvidia-smi >/dev/null 2>&1; then
  if [ $wsl = 1 ] && [ -x /usr/lib/wsl/lib/nvidia-smi ]; then hint="the Windows driver's is in /usr/lib/wsl/lib, not on PATH: tools/install-prerequisites.sh --yes links it"
  elif [ $wsl = 1 ]; then hint="install the NVIDIA driver on Windows (it provides the GPU to WSL2); do not install one inside WSL"
  else hint="install the NVIDIA driver for your GPU: https://www.nvidia.com/Download/index.aspx (Ubuntu: sudo ubuntu-drivers install)"; fi
  row MISSING nvidia-driver "nvidia-smi not found" "$hint"
elif ! q=$(nvidia-smi --query-gpu=name,driver_version,memory.total,compute_cap --format=csv,noheader,nounits 2>/dev/null) || [ -z "$q" ]; then
  row MISSING nvidia-driver "nvidia-smi found but sees no GPU" "check the driver: nvidia-smi; reboot after a driver install"
else
  gpu_ok=1
  IFS=, read -r gname gdrv gmem cc <<< "$(head -1 <<< "$q")"
  gname=${gname# } gdrv=${gdrv# } gmem=${gmem# } cc=${cc# }
  dcuda=$(nerd_driver_cuda)
  row OK nvidia-driver "$gdrv (CUDA up to ${dcuda:-?}), $gname, compute capability $cc"
  [ "$(grep -c . <<< "$q")" -gt 1 ] && row WARN gpus "$(grep -c . <<< "$q") GPUs; the container gets all, llama-server uses them together" "CUDA_VISIBLE_DEVICES: \"0\" for the llm service in compose.override.yaml pins one (docs/OPERATE.md)"
  [[ "$gmem" =~ ^[0-9]+$ ]] && vram_mib=$gmem
  # The image's CUDA must not be newer than the driver supports.
  need=${NERD_CUDA_VERSION%.*}
  if [ -n "$dcuda" ] && ! nerd_ver_ge "$dcuda" "$need"; then
    row MISSING cuda "image needs CUDA $NERD_CUDA_VERSION, the driver supports $dcuda" "update the NVIDIA driver, or set NERD_CUDA_VERSION in .env to one the driver supports (12.4.1 needs driver 550+)"
  else
    row OK cuda "build: CUDA_ARCH=$NERD_CUDA_ARCH CUDA_VERSION=$NERD_CUDA_VERSION, server image $NERD_SERVER_IMAGE"
  fi
  # Compute capability 7.5 and up is what the fork's CUDA code targets well;
  # older cards are untested.
  ccn=${cc/./}
  if [[ "$ccn" =~ ^[0-9]+$ ]] && [ "$ccn" -lt 75 ]; then
    row WARN gpu-arch "compute capability $cc is older than Turing; untested"
  fi
fi

# --- container toolkit / CDI --------------------------------------------------------
if nerd_no_gpu; then
  :   # no GPU in the container
elif [ $docker_ok = 1 ]; then
  cdi=0 rt=0
  nerd_have_cdi && nerd_docker_cdi && cdi=1
  docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q nvidia && rt=1
  hook=0; command -v nvidia-container-runtime-hook >/dev/null 2>&1 && hook=1
  if [ $cdi = 1 ]; then
    row OK gpu-in-docker "CDI spec present, docker resolves it: --device nvidia.com/gpu=all"
  elif [ $rt = 1 ] || [ $hook = 1 ]; then
    row OK gpu-in-docker "nvidia-container-toolkit: --gpus all"
  elif nerd_have_cdi; then
    row MISSING gpu-in-docker "CDI spec present but this docker does not resolve CDI devices" "Docker 28.2+ does by default; older: add {\"features\":{\"cdi\":true}} to /etc/docker/daemon.json and restart docker"
  else
    row MISSING gpu-in-docker "neither nvidia-container-toolkit nor a CDI spec" "tools/install-prerequisites.sh (installs the toolkit and generates the CDI spec)"
  fi
  [ "$NERD_GPU" != auto ] && row WARN gpu-mode "NERD_GPU=$NERD_GPU forced in .env (auto picks: $(nerd_gpu_args))"
elif command -v nvidia-ctk >/dev/null 2>&1 || command -v nvidia-container-runtime-hook >/dev/null 2>&1 || nerd_have_cdi; then
  row WARN gpu-in-docker "NVIDIA container toolkit or CDI spec present; docker's side not checked (docker unusable)"
else
  row MISSING gpu-in-docker "neither nvidia-container-toolkit nor a CDI spec" "tools/install-prerequisites.sh (installs the toolkit and generates the CDI spec)"
fi

# --- VRAM against the variant, context and slots --------------------------------------
# llama_need_mib above. Overflow is silent on some drivers (WSL2/WDDM: no error, 3-8x slower), so it is better
# caught here.
need_mib=$(llama_need_mib)
if [ $gpu_ok = 1 ]; then
  if [ -z "$vram_mib" ]; then
    # Unified memory (GB10 and similar): nvidia-smi reports no total, so compare with MemAvailable, the memory
    # the kernel can hand out now. Not cudaMemGetInfo: on GB10 it reports MemFree and counts the reclaimable
    # page cache as used (17 GiB less than MemAvailable on a DGX Spark, ticket 1449). A shortfall here is not
    # a refused start: llama-server allocates what -c/-ngl say, and running out of unified memory has frozen
    # GB10 machines whole and OOM-killed neighbours. Measured (1449, 64K, one slot, MTP): MemAvailable fell
    # ~1.2 GiB more than need_mib, and the prompt cache in RAM (NERD_CACHE_RAM) comes on top as it fills.
    avail_mib=$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null)
    want_mib=$(( need_mib + ${NERD_CACHE_RAM:-4096} + 2048 ))
    gib() { echo "$(( $1 / 1024 )).$(( ($1 % 1024) * 10 / 1024 ))"; }
    if ! [[ "$avail_mib" =~ ^[0-9]+$ ]]; then
      row OK vram "unified memory (no dedicated total); $NERD_MODEL_VARIANT at ${NERD_CTX} needs about $(gib "$need_mib") GiB of it"
    elif [ "$avail_mib" -lt "$need_mib" ]; then
      row MISSING memory "unified memory: $(gib "$avail_mib") GiB available, $NERD_MODEL_VARIANT at context $NERD_CTX needs about $(gib "$need_mib") GiB" \
        "free memory first (other GPU jobs share it; on GB10 running out can freeze the machine), or NERD_CTX=32768 in .env"
    elif [ "$avail_mib" -lt "$want_mib" ]; then
      row WARN memory "unified memory: $(gib "$avail_mib") GiB available; $NERD_MODEL_VARIANT at context $NERD_CTX needs about $(gib "$need_mib") GiB, plus the prompt cache (NERD_CACHE_RAM ${NERD_CACHE_RAM:-4096} MiB) and a margin: tight" \
        "free memory first, or a smaller NERD_CTX / NERD_CACHE_RAM in .env"
    else
      row OK memory "unified memory: $(gib "$avail_mib") GiB available; $NERD_MODEL_VARIANT at context $NERD_CTX needs about $(gib "$need_mib") GiB"
    fi
  elif [ "$need_mib" -le $((vram_mib - 512)) ]; then
    row OK vram "$vram_mib MiB; $NERD_MODEL_VARIANT at context $NERD_CTX needs about $need_mib MiB"
  elif [ "$need_mib" -le "$vram_mib" ]; then
    h="close other GPU users (a desktop takes 200-500 MiB) or set NERD_CTX=32768 in .env"
    [ "$NERD_MODEL_VARIANT" = q2 ] || case "${NERD_MTP:-auto}:$NERD_MODEL_VARIANT" in on:*|auto:q1mtp)
      h="it fit on an 8 GB laptop card at 64K with the desktop on (8005 MiB); if the server is slow or fails to start: NERD_MTP=off in .env (~750 MiB less), or $h" ;; esac
    row WARN vram "$vram_mib MiB; $NERD_MODEL_VARIANT at context $NERD_CTX needs about $need_mib MiB: tight" "$h"
  else
    case "$NERD_MODEL_VARIANT" in
      q2) h="NERD_MODEL_VARIANT=q1 in .env" ;;
      q1mtp) h="NERD_MTP=off in .env (the head unused: ~750 MiB less, measured), or NERD_CTX=32768" ;;
      qwen4) h="NERD_MOE_CPU=99 in .env (expert weights in host RAM: ~5.8 GB of VRAM at 64K, measured), or NERD_CTX=32768" ;;
      *) h="NERD_CTX=32768 in .env (Q1 at 32K: about 6.6 GiB)" ;;
    esac
    row MISSING vram "$vram_mib MiB; $NERD_MODEL_VARIANT at context $NERD_CTX needs about $need_mib MiB" "$h"
  fi
fi

# --- RAM -----------------------------------------------------------------------------
ram_kib=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null)
[ -z "$ram_kib" ] && ram_kib=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 ))
[ "$ram_kib" = 0 ] && ram_kib=""
if [ -n "$ram_kib" ]; then
  ram_gib=$((ram_kib / 1024 / 1024))
  if [ "$ram_gib" -lt 8 ]; then row MISSING ram "${ram_gib} GiB" "at least 8 GiB, 16 recommended (model file, Node, Chromium, the build)"
  elif [ "$ram_gib" -lt 15 ]; then row WARN ram "${ram_gib} GiB" "16 GiB recommended$([ $wsl = 1 ] && echo '; WSL2 gets half of the Windows RAM by default (.wslconfig memory=)')"
  else row OK ram "${ram_gib} GiB"; fi
  # qwen4's 32 GB of weights are mmap'd from the models volume: with less RAM the
  # experts are read from disk again and again (an 8 GB card under WSL with 25 GiB ran, page cache full).
  if [ "$NERD_MODEL_VARIANT" = qwen4 ] && [ -z "${NERD_MODEL_GGUF:-}" ] && [ "$ram_gib" -lt 24 ]; then
    row WARN ram "${ram_gib} GiB; qwen4 maps 32 GB of weights" "24 GiB or more (measured with 25 under WSL), 32+ better$([ $wsl = 1 ] && echo '; .wslconfig [wsl2] memory=')"
  fi
fi

# --- disk -----------------------------------------------------------------------------
# Image 4-6 GB, the CUDA devel base and build cache about 8 GB more while
# building, the model 6-7 GB (qwen4: 32 GB in two parts, in the models volume under docker's root dir;
# counted unless its last part is already there).
droot=/var/lib/docker
[ $docker_ok = 1 ] && droot=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)
probe=$droot; while [ ! -d "$probe" ] && [ "$probe" != / ]; do probe=$(dirname "$probe"); done
free_gib=$(df -Pk "$probe" 2>/dev/null | awk 'NR==2 {print int($4/1024/1024)}')
have_img=0; [ $docker_ok = 1 ] && docker image inspect "$NERD_IMAGE" >/dev/null 2>&1 && have_img=1
want=22; [ $have_img = 1 ] && want=8
if [ "$NERD_MODEL_VARIANT" = qwen4 ] && [ -z "${NERD_MODEL_GGUF:-}" ]; then
  # want counts ~7 GB of model (Bonsai); qwen4 needs 25 more unless its last part is downloaded (looked
  # up with the agent's image when it is here: no other image is pulled for this)
  have_q4=0
  # the volume first: docker run -v would create a missing one, and a check changes nothing
  [ $have_img = 1 ] && docker volume inspect "${NERD_MODELS_VOLUME:-nerd-models}" >/dev/null 2>&1 && docker run --rm --entrypoint test -v "${NERD_MODELS_VOLUME:-nerd-models}":/m "$NERD_IMAGE" \
    -s /m/Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf >/dev/null 2>&1 && have_q4=1
  [ $have_q4 = 1 ] || want=$((want + 25))
fi
if [ -z "$free_gib" ]; then row WARN disk "cannot read free space of $droot"
elif [ "$free_gib" -lt $((want / 2 + 2)) ]; then row MISSING disk "$free_gib GiB free at $droot" "about $want GiB needed ($([ $have_img = 1 ] && echo 'model' || echo 'build, image and model')); docker system prune, or move docker's data-root"
elif [ "$free_gib" -lt "$want" ]; then row WARN disk "$free_gib GiB free at $droot" "about $want GiB recommended; after the build: docker builder prune frees the build cache"
else row OK disk "$free_gib GiB free at $droot$([ $have_img = 1 ] && echo ", image $NERD_IMAGE present")"; fi

# --- ports --------------------------------------------------------------------------------
if [ -n "${NERD_NETWORK:-}" ]; then
  row WARN ports "NERD_NETWORK=$NERD_NETWORK: ports are not published; not checked" "containers sharing one network need different NERD_SSH_PORT/NERD_APP_PORT/NERD_LLAMA_PORT"
else
  ours=""; [ $docker_ok = 1 ] && ours=$(docker port "$NERD_NAME" 2>/dev/null)
  for pair in "ssh:$NERD_SSH_PORT" "app:$NERD_APP_PORT"; do
    what=${pair%%:*} p=${pair#*:} WHAT=$(echo "${pair%%:*}" | tr a-z A-Z)
    if ! [[ "$p" =~ ^[0-9]+$ ]] || [ "$p" -lt 1 ] || [ "$p" -gt 65535 ]; then
      row MISSING "port-$what" "'$p' is not a port" "fix NERD_${WHAT}_PORT in .env"
    elif grep -q ":$p\$" <<< "$ours"; then
      row OK "port-$what" "$p (published by the running $NERD_NAME)"
    elif nerd_port_busy "$p"; then
      row MISSING "port-$what" "$p is in use" "choose a free port: NERD_${WHAT}_PORT in .env (ss -ltnp shows who has it)"
    else
      row OK "port-$what" "$p free"
    fi
  done
fi

# --- ssh public key ---------------------------------------------------------------------------
if kf=$(nerd_keys_file) && [ -s "$kf" ]; then
  if grep -q '^\(ssh-\|ecdsa-\|sk-\)' "$kf"; then row OK ssh-key "$kf ($(grep -c . "$kf") key(s))"
  else row MISSING ssh-key "$kf is not a public key file" "point NERD_AUTHORIZED_KEYS_FILE at a .pub file"; fi
else
  row MISSING ssh-key "no public key (${NERD_AUTHORIZED_KEYS_FILE:-~/.ssh/id_*.pub})" "ssh-keygen -t ed25519, or copy the public key of the machine you will connect from and set NERD_AUTHORIZED_KEYS_FILE"
fi

# --- network (WARN only: an image already built and a model already fetched need none) -------
if [ $offline = 0 ] && command -v curl >/dev/null 2>&1; then
  for u in https://huggingface.co https://registry.npmjs.org https://registry-1.docker.io/v2/ https://github.com https://nodejs.org/dist/; do
    if curl -sS -o /dev/null -m 10 "$u" 2>/dev/null; then row OK net "$u reachable"
    else row WARN net "$u not reachable" "needed for the first build ($u) or the model download; behind a proxy set HTTPS_PROXY for docker too"; fi
  done
fi

echo
if [ $missing -gt 0 ]; then
  echo "$missing MISSING, $warn WARN. Fix the MISSING lines (tools/install-prerequisites.sh does most on Ubuntu/Debian), then run this again."
  exit 1
fi
echo "Nothing missing ($warn WARN). Next: cp env.example .env (optional), then ./UP"
exit 0
