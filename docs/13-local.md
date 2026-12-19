# 13 addendum. A free local image adapter on an M4 Pro with 24 GB

Research date: 19 December 2026. Target machine: Apple M4 Pro, 24 GB unified memory, about 17 GB free disk.
Nothing was installed or downloaded; every figure below comes from the cited pages, not from a local run.

## Short answer

**Recommended: mflux (MLX) running FLUX.2 [klein] 4B from a pre-quantised 4-bit or 8-bit mflux checkpoint, driven as a CLI subprocess (`mflux-generate-flux2-edit --image-paths ...`).**

- Weights are Apache 2.0, so there is no licence question at all [1][2].
- A pre-quantised 4-bit mflux checkpoint is about 4.3 GB on disk [9], the only candidate that fits 17 GB free disk with room to spare.
- Loaded weights are 8.6 GB at 8-bit and 4.6 GB at 4-bit [4], comfortably inside 24 GB.
- Native multi-reference editing; `--image-paths` takes one or more files [4].
- Published speed: about 20 to 27 s for 1024x1024, 4 steps, on an M4 Pro (64 GB) [4].
- MLX is native Apple Silicon; mflux is MIT and actively released (v0.25.0, 18 December) [3][6].

**Runner-up: mflux running FLUX 3 Image Klein (5.6B), once about 25 GB of disk can be freed.**

- Better model: up to 10 references [6][7], newer quality tier.
- But each checkpoint is about 20 GB to download before `mflux-save -q 4` brings it to 5.0 GB [6], it is gated, the 4-bit peak was 18.5 GB on a 64 GB M4 Pro (tight on 24 GB), and a 1024 image took about 105 s [6].
- Licence is the FLUX Kommunity License: non-commercial use allowed, so a private personal comic is fine [6][7].
- Best used as the `premium` tier, or as the default if disk is cleared.

Why not the others, in one line each:

- **Draw Things**: excellent Mac app with FLUX.2 and FLUX 3 klein support [12], but the HTTP API is undocumented (A1111-style, community-reverse-engineered) and multi-reference ("moodboard") over the API is only claimed in a third-party changelog mirror [11][13].
- **ComfyUI**: best documented HTTP API with typed `execution_error` messages [14][15], but adds a full PyTorch stack, MPS rather than MLX, and its FLUX quantised files are FP8 or INT formats aimed at NVIDIA [16][7].
- **diffusers on MPS**: works (`Flux2KleinPipeline`, "switch to mps") [1][17], but you must write and host the Python service yourself, and the official repo is 23.7 GB [10].
- **Qwen-Image-Edit-2511 / Qwen-Image-2.1**: too big for this disk and RAM (2511: about 58 GB download, 15.5 GB text encoder alone [5]; 2.1: 32 GB bf16, 46 GB peak bf16 [8]).

## Comparison table

| Option | Headless driver | Max refs | Sizes / aspect | Transparency | Weights licence | Disk (weights) | Fits 24 GB? | Speed per 1024 image (published) | How failures surface |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **mflux + FLUX.2 klein 4B** (recommended) | CLI subprocess `mflux-generate-flux2` / `mflux-generate-flux2-edit` [4]; Python API too; community HTTP wrapper "mfluxible" exists [3] | Not stated by mflux or the official card; third-party klein APIs cap at 4 [18][19] (unconfirmed for local) | Any `--width`/`--height` (example 1024x560) [4]; multiple of 16 likely (confirmed for FLUX 3 in mflux [6], not stated for FLUX.2) | No (RGB only) | Apache 2.0 [1][2] | 4.3 GB pre-quantised 4-bit [9]; about 15 GB for the official download [4] | Yes: 4.6 GB (q4) to 8.6 GB (q8) loaded; 16 GB bf16 [4] | About 27 s native encoder, about 20 s with `--small-text-encoder`, bf16, 4 steps, M4 Pro 64 GB [4]; about 11 s at 512 on M3 Pro 18 GB, q4 [9] | Process exit code plus stderr Python exception; refuses mismatched checkpoints, fails on unwritable output, LoRA errors raise, options warn at parse time [3]; SIGTERM stops at step end [3]; `mflux-capabilities` dumps options as JSON [3] |
| mflux + FLUX.2 klein 9B | Same CLI | Same as above | Same | No | FLUX Non-Commercial License [2] (personal private use OK) | about 32 GB official [4]; community 4-bit repo exists [20] | Peak 11.6 GB at q8, 20.1 GB bf16 [4] | Not published for M-series | Same as above |
| **mflux + FLUX 3 Image Klein 5.6B** (runner-up) | CLI `mflux-generate-flux3` / `mflux-generate-flux3-edit` [6] | 1 to 10 [6][7] | Multiples of 16; edit output defaults to first reference's size [6]; BFL claims native 4K [7] | No | FLUX Kommunity License v1.0: non-commercial use allowed; commercial for under US$5M revenue [6][7] | about 20 GB download per checkpoint; saved 5.0 GB (q4), 7.1 GB (q6), 9.2 GB (q8) [6] | Borderline: peak 18.5 GB (q4) to 22.8 GB (q8) measured before a lower-memory VAE change [6] | About 105 s incl. load, 6.4 s per step, 16 steps, M4 Pro 64 GB; quantisation does not speed it up [6] | Same as mflux above; gated repo needs `hf auth login` [6] |
| mflux + Qwen-Image-2.1 (7.1B) | CLI `mflux-generate-qwen-2.1-edit` [8] | Up to 10 [3] | Turbo: 1024 px or larger [8] | Claimed native RGBA in press [21]; mflux says decode returns RGB only (alpha holds edit masks) [8] | Qwen Research License, non-commercial [21] | about 32 GB bf16; q8 save 17 GB [8] | No in practice (46 GB peak bf16; `--ssd-stream` cut to 6.1 GB on an M5 Ultra [8], untested on 24 GB) | About 78 s for 40 steps bf16 on M5 Max [8] | Same as mflux |
| mflux + Qwen-Image-Edit-2511 (20B) | CLI `mflux-generate-qwen-edit --model qwen-image-edit-2511` [5] | Multi (count not stated) [5][22] | Not stated | No | Apache 2.0 [22] | about 58 GB [5] | No (text encoder 15.5 GB unquantised plus transformer) [5] | Not published | Same as mflux |
| Draw Things (app API, gRPCServerCLI, draw-things-cli) | App: HTTP API server toggle (A1111-style `/sdapi/v1/txt2img` on 7860, community-documented only) [11]; gRPC on 7859; standalone `gRPCServerCLI-macOS <models dir>` and `draw-things-cli generate --model ... --prompt ...` [13] | Moodboard multi-reference exists in app [12]; over gRPC only per a third-party changelog mirror [11]; CLI flags for references not documented [13] | App-defined | Not confirmed | Per model (same as above); app code is GPL-v3 [13] | Ships `flux_2_klein_4b_q6p.ckpt` (size not stated) [13] | Likely (Draw Things is Mac-optimised); not quantified | Not published | Undocumented: gRPC status codes or HTTP errors; a client wrapper notes the HTTP API silently rejects or renames config keys [11] |
| ComfyUI on Apple Silicon | HTTP: `POST /prompt` (workflow JSON), `POST /upload/image`, `GET /history/{id}`, `GET /view`, WebSocket `/ws` [14] | Workflow-defined; official klein edit templates use 2 `LoadImage` nodes [16]; FLUX 3 klein up to 10 [7] | Workflow-defined | Not native | Per model | FP8 klein files [16] (FP8 support on MPS not confirmed); plus PyTorch env | Probably, for 4B | Only NVIDIA figures published (4B: 1.2 s, 8.4 GB VRAM on RTX 5090) [16] | Best typed: `/prompt` returns `error` and `node_errors` on validation [14]; WebSocket `execution_error` with `node_id`, `exception_type`, `exception_message`, `traceback` [15] |
| diffusers on MPS | Your own Python service | Pipeline accepts a list for `image=` (FLUX.2 klein, Qwen Edit) [1][22] | Any | No | Per model | Official 4B repo is 23.7 GB [10] | 4B with `enable_model_cpu_offload` probably; not measured on MPS | Not published; diffusers MPS ran Qwen 2.1 at about 85 s per 40 steps on M5 Max [8] | Python exceptions in your own code; MPS tensors over 2^32 elements unsupported; batching can crash [17] |

## How it maps onto the port request

Adapter shape: a Bun `Bun.spawn` call to the mflux CLI, one process per image, with `HF_HUB_OFFLINE=1` so a missing model fails instead of downloading (standard Hugging Face hub variable; behaviour with mflux not tested).

| Port field | mflux FLUX.2 klein mapping |
| --- | --- |
| prompt | `--prompt`. No `--negative-prompt` for FLUX.2 [4]. |
| ordered reference images, each with a role | `--image-paths a.png b.png ...` keeps order [4]. The model has no role field, so the adapter writes roles into the prompt ("Image 1 is the character sheet; keep this face and outfit. Image 2 is the style reference; copy its line work and palette."). BFL's klein prompting guide recommends describing relationships and letting images carry the details [23]. Reject more than 4 references as `unsupported` until a local test proves a higher cap. With zero references, call `mflux-generate-flux2` instead. |
| aspect ratio with a minimum long edge | Compute `--width`/`--height` from the ratio, set the long edge to max(min long edge, tier default), round both to multiples of 16. Reject a long edge above a tested ceiling (suggest 1536 to 2048; VAE decode at 2048 is 5.6 GB [4]) as `unsupported`. |
| background opaque or transparent | `opaque`: native. `transparent`: not native in any viable option. Either return typed `unsupported`, or generate on a flat chroma background and run a separate matting step (matting tool not researched here). |
| quality tier `draft` | 4B 4-bit, 4 steps, long edge 768. |
| quality tier `standard` | 4B 8-bit (or 4-bit if disk forces it), 4 steps, long edge 1024. |
| quality tier `final` | 4B 8-bit at long edge 1536, or 4B Base (Apache 2.0, more steps, `--guidance` above 1.0 [4]); Base adds another download. |
| quality tier `premium` | FLUX 3 Image Klein q4 if installed; otherwise typed `unsupported` (or fall through to a cloud adapter). |
| seed | `--seed` [4]. |

Failure typing (proposal; string matches are not confirmed against mflux output):

| Typed failure | Signal |
| --- | --- |
| `model_missing` | Preflight: check the local Hugging Face cache path for the model id before spawning; at runtime, Hugging Face "not found in cache" style exceptions under `HF_HUB_OFFLINE=1`; mflux refusing a checkpoint whose weight names do not match [3]. |
| `out_of_memory` | stderr contains `Insufficient Memory` or `kIOGPUCommandBufferCallbackErrorOutOfMemory` (the MLX Metal OOM string seen in mlx-lm [24]), or the process ends by SIGKILL (the mflux README notes runs that exceed memory are "killed" [4]). |
| `unsupported` | Adapter-side validation (ref count, size, transparency, tier); mflux parse-time option warnings [3]; `mflux-capabilities --json` to discover supported options at startup [3]. |
| `output_failed` | Non-zero exit when the output cannot be written (fixed in v0.23.0) [3]; also verify the file exists. |
| `cancelled` | Send SIGTERM; mflux stops at the end of the current step [3]. |

## Open doubts

1. Maximum reference count for FLUX.2 klein in mflux is not stated anywhere official; 4 comes from third-party hosted APIs [18][19]. Test 5 or more locally.
2. Whether FLUX.2 sizes must be multiples of 16 in mflux (confirmed only for FLUX 3 [6]).
3. No published 24 GB measurement for any option; all mflux timings are from 64 GB or M5 machines. Expect slower on 24 GB if anything swaps.
4. Community pre-quantised repos (Runpod, ar9av, lpalbou) are third-party re-uploads; confirm they match the mflux version installed (Runpod says v0.16.0+, ar9av tested 0.18.0 [9]) and that `--image-paths` edit works with them (the Runpod card shows no edit example).
5. mflux exact stderr strings for OOM and missing model are inferred from MLX and Hugging Face behaviour, not documented by mflux.
6. Draw Things: no official HTTP API reference found; moodboard over gRPC is only in a third-party mirror; `draw-things-cli` reference-image flags not documented in the README.
7. ComfyUI: FP8 weight support on MPS and Apple Silicon speed not confirmed from primary docs; full `execution_error` field list comes from a third-party reference and copies of `execution.py`, not official docs [15].
8. Qwen-Image-2.1 transparency: press says native RGBA [21] but mflux says its decode returns RGB only [8]. The official Hugging Face card was not reachable.
9. FLUX 3 Image Klein: a press item says the card advises a prompt upsampler; BFL's blog presents it as an API feature [7]; mflux has not ported it (separate 18.8 GB model) [6]. Quality without it is unverified.
10. Disk: 17 GB free means even the 4-bit 4B checkpoint plus Python, MLX and the uv tool environment must fit; the size of the mflux install itself was not found.

## Sources

1. FLUX.2 [klein] 4B model card. https://huggingface.co/black-forest-labs/FLUX.2-klein-4B
2. BFL blog, "FLUX.2 [klein]: Towards Interactive Visual Intelligence" (15 January 2026). https://bfl.ai/blog/flux2-klein-towards-interactive-visual-intelligence
3. mflux README and releases. https://github.com/filipstrand/mflux and https://github.com/filipstrand/mflux/releases
4. mflux FLUX.2 README. https://github.com/filipstrand/mflux/blob/main/src/mflux/models/flux2/README.md
5. mflux Qwen README. https://github.com/filipstrand/mflux/tree/main/src/mflux/models/qwen
6. mflux FLUX 3 README. https://github.com/filipstrand/mflux/blob/main/src/mflux/models/flux3/README.md
7. BFL blog, FLUX 3 Image Klein (15 October 2026). https://bfl.ai/blog/flux-3-image-klein
8. mflux Qwen-Image-2.1 README. https://github.com/filipstrand/mflux/blob/main/src/mflux/models/qwen21/README.md
9. Runpod/FLUX.2-klein-4B-mflux-4bit model card. https://huggingface.co/Runpod/FLUX.2-klein-4B-mflux-4bit ; ar9av/FLUX.2-klein-4B-mflux-4bit. https://huggingface.co/ar9av/FLUX.2-klein-4B-mflux-4bit
10. FLUX.2 klein 4B file tree. https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/main
11. Draw Things HTTP API community notes (gist) and a third-party client changelog. https://gist.github.com/xeoncross/a84b2ebcf48f13d4f9cb2f87fba0407b ; https://lmstudio.ai/ceveyne/draw-things-chat/files/docs/CHANGELOG.md
12. Draw Things release notes. https://drawthings.ai/downloads/
13. Draw Things community repository README. https://github.com/drawthingsai/draw-things-community
14. ComfyUI server routes. https://docs.comfy.org/development/comfyui-server/comms_routes
15. ComfyUI messages (official) and a third-party WebSocket events reference. https://docs.comfy.org/development/comfyui-server/comms_messages ; https://www.mintlify.com/Comfy-Org/ComfyUI/api/websocket-events
16. ComfyUI FLUX.2 klein tutorial. https://docs.comfy.org/tutorials/flux/flux-2-klein
17. diffusers MPS guide. https://huggingface.co/docs/diffusers/optimization/mps
18. Verda FLUX.2 [klein] docs (max 4 input images). https://docs.verda.com/inference/image-models/flux-2-klein/
19. Magnific FLUX.2 klein API reference (up to 4 references). https://docs.magnific.com/api-reference/text-to-image/flux-2-klein/overview
20. lpalbou/flux2-klein-9b-4bit. https://huggingface.co/lpalbou/flux2-klein-9b-4bit
21. Qwen-Image-2.1 coverage (RGBA, research licence; secondary). https://aiweekly.co/alerts/alibaba-ships-qwen-image-21-7b-dit-with-native-2048x2048-and-rgba-drops-apache
22. Qwen-Image-Edit-2511 model card. https://huggingface.co/Qwen/Qwen-Image-Edit-2511
23. BFL FLUX.2 klein prompting guide. https://docs.bfl.ai/guides/prompting_guide_flux2_klein
24. mlx-lm issue showing the Metal OOM string. https://github.com/ml-explore/mlx-lm/issues/644
