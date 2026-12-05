# Bild-Schnittstellen (2.17.0)

Stand: 15.10.2026. Jeder Adapter in `apps/server/src/services/ai/images/` ist **nach der offiziellen Referenz gebaut und nicht live geprüft** – der Nutzer hatte bei der Entwicklung keinen der Dienste zur Hand.

- Die Testattrappen in `apps/server/src/routes/ai-mock-images.ts` bilden genau die hier beschriebenen Formen nach.
- `apps/server/test/pack2170.test.ts` prüft die ausgehenden Anfragen Feld für Feld.

Ändert ein Anbieter seine API, ist diese Datei der Ausgangspunkt.

**Gemeinsam für alle Adapter**
- Antworten gelten nur, wenn die Bytes PNG, JPEG oder WebP sind (`sniffImageType`); SVG und HTML werden abgelehnt.
- Die Bilder werden unverändert gespeichert (keine Umkodierung, Transparenz bleibt).
- Ergebnis-URLs: Liegt die Adresse auf dem Host der Verbindung, wird sie direkt geladen. Sonst nur über `fetchPublic`, also nur öffentliche Adressen, mit Bytegrenze.
- Masken kommen immer als „weiß = neu malen“ und werden je Dienst umgewandelt (`images/util.ts`).

| Dienst | Referenz (gelesen am 15.10.2026) |
|---|---|
| OpenAI Images | developers.openai.com/api/reference … images/methods/generate, …/edit, …/images (Stream-Ereignisse) |
| OpenAI Responses (ChatGPT-Abo) | developers.openai.com/api/reference/typescript/resources/responses (Werkzeug `image_generation`) |
| Ollama | offizieller Client ollama-js `src/interfaces.ts`, `types/model/capability.go` |
| Google Gemini | ai.google.dev/api/generate-content (GenerationConfig, ImageConfig) |
| Black Forest Labs | api.bfl.ai/openapi.json |
| Stability AI | api.stability.ai/v2alpha/openapi (v2beta-Pfade) |
| fal.ai | fal.ai/docs/model-apis/model-endpoints/queue |
| Replicate | replicate.com/docs/reference/http |
| ComfyUI | docs.comfy.org (Server-Routen) und `server.py` |
| AUTOMATIC1111 | `modules/api/api.py`, `models.py`, `processing.py` |

## OpenAI und kompatible Dienste (`openai.ts`)

**Auth:** `Authorization: Bearer <key>`.

**Basis:** die URL der Verbindung; `/v1` wird ergänzt, außer sie endet auf `/vN` oder `/openai`.

**Erzeugen:** `POST /images/generations` (JSON)
- Felder: `model`, `prompt` (max. 32 000 Zeichen), `n` (1–10), `size`, `quality`.
- Nur GPT-Image-Modelle: `background` (`transparent`/`opaque`/`auto`), `output_format` (`png`/`jpeg`/`webp`), `moderation` (`low`/`auto`).
- `size`:
  - Standard sind `1024x1024`, `1536x1024`, `1024x1536` und `auto`.
  - `gpt-image-2` und `2.5` nehmen beliebige `WxH` (durch 16 teilbar, Seitenverhältnis 1:3 bis 3:1, höchstens 3840×2160).
- `quality`: `low`/`medium`/`high`/`auto`, bei 2.5 zusätzlich `xhigh`/`max`.
- GPT-Image-Modelle antworten immer base64. `response_format` und `style` gelten nur für alte Modelle (dall-e) und gehen nur dorthin.

**Antwort:** `{ data: [{ b64_json | url, revised_prompt? }], usage? }`.

**Stream** (`stream: true`, `partial_images` 0–3):
- SSE-Ereignisse `image_generation.partial_image` (`b64_json`, `partial_image_index`) und `image_generation.completed` (`b64_json`).
- Bei Bearbeitungen `image_edit.*`.
- Der Server streamt nur bei einem Bild pro Anfrage.

**Bearbeiten:** `POST /images/edits` (multipart)
- Felder: `image` bzw. `image[]` (bis 16 Bilder, je unter 50 MB, PNG/WebP/JPEG), `prompt`, `mask`, `input_fidelity` (nur 1/1.5), dazu die Felder wie oben.
- `mask`: PNG unter 4 MB in Größe des ersten Bildes; **transparente** Stellen werden neu gemalt.

`/images/variations` ist abgeschaltet; Varianten laufen über `edits` mit Prompt.

**Modellnamen laut Referenz:**
- `gpt-image-1`, `gpt-image-1-mini`, `gpt-image-1.5`;
- `gpt-image-2` (+ `-2026-04-21`);
- `gpt-image-2.5-sunburst` / `-flare` (+ `-2026-09-08`);
- `chatgpt-image-latest`.

## ChatGPT-Abo (`chatgptImages`)

**Anfrage:** `POST <basis>/responses` mit
- `tools: [{ type: "image_generation", size, quality, background, output_format, moderation, partial_images: 2, input_image_mask? }]`;
- `tool_choice: { type: "image_generation" }`;
- `store: false`, `stream: true`;
- `instructions`.

**Werte aus den Zusatzfeldern des Modells:**
- Das aufrufende Chat-Modell steht in `chatModel` (Standard `gpt-5`).
- Optional wählt `imageModel` das Bildmodell des Werkzeugs.

**Ereignisse:** `response.image_generation_call.partial_image` (`partial_image_b64`) und `response.output_item.done` mit `item.type = "image_generation_call"` (`result` = base64, `revised_prompt`).

**Offen:** Ob das Abo-Backend (`chatgpt.com/backend-api/codex`) das Werkzeug erlaubt, ist nicht belegt. Meldet es einen Fehler, erscheint der Fehler im Chat.

## Ollama (`ollama.ts`)

Experimentell, laut Ollama-Blog bisher nur unter macOS.

**Anfrage:** `POST /api/generate` mit `model`, `prompt`, `width`, `height`, `steps` (oben, nicht in `options`), `options.seed`, `stream: true`.

**Strom (NDJSON):** Fortschritt über `completed` / `total` (Schritte); die letzte Zeile trägt `image` (base64 PNG) und `done: true`.

**Bildmodelle** melden in `/api/tags` die Fähigkeit `image`, z. B. `x/z-image-turbo` und `x/flux2-klein`.

## Google Gemini (`google.ts`)

**Auth:** `x-goog-api-key`.

**Modelle:** `GET /v1beta/models` (`supportedGenerationMethods`).

**Erzeugen:** `POST /v1beta/models/<modell>:generateContent` mit
- `contents[].parts`: `{ text }` und Eingabebilder als `{ inlineData: { mimeType, data } }`;
- `generationConfig.responseModalities: ["TEXT", "IMAGE"]`;
- `imageConfig.aspectRatio`: 1:1, 1:4, 4:1, 1:8, 8:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9;
- `imageConfig.imageSize`: `512`, `1K`, `2K`, `4K`;
- `seed`.

**Antwort:** `candidates[0].content.parts[]` mit `inlineData` (Bild) und `text`. Teile mit `thought: true` (Denkbilder) werden übersprungen.

**Modelle und Grenzen:**
- `gemini-2.5-flash-image`, `gemini-3-pro-image`, `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image`, `gemini-nano-banana-2.1`.
- Bis 14 Referenzbilder.
- **Imagen ist abgeschaltet** und wird deshalb nicht unterstützt.

**Chat mit Gemini** läuft über den OpenAI-kompatiblen Endpunkt `…/v1beta/openai` (Bearer-Key).

## Black Forest Labs (`bfl.ts`)

**Auth:** `x-key`.

**Basis:** `https://api.bfl.ai`; regional auch `api.eu.bfl.ai` und `api.us.bfl.ai`.

**Auftrag:** `POST /v1/<modell>` liefert `{ id, polling_url }`. Danach `GET polling_url` bis `status`:
- `Ready` → `result.sample`, eine signierte URL, **10 Minuten gültig**.
- Fehlerzustände: `Error`, `Failed`, `Request Moderated`, `Content Moderated`, `Task not found`.
- Weitere Zustände: `Pending`, `Reasoning`, `Generating` (mit `progress`).

**Felder je Modell (laut openapi.json):**
- `flux-2-pro` / `-max` / `-flex` / `-klein-*`:
  - `prompt`, `width`, `height` (ab 64, durch 16 teilbar), `seed`;
  - `input_image`, `input_image_2` … (bis 8, Klein bis 4);
  - `safety_tolerance` 0–7, `output_format`;
  - pro/max: `disable_pup`; flex: `steps` 1–50, `guidance` 1.5–10, `prompt_upsampling`.
- `flux-kontext-pro` / `-max`: `aspect_ratio`, `input_image` … `_4`, `safety_tolerance` 0–6, `prompt_upsampling`.
- `flux-pro-1.1`: `width` / `height` 256–1440, `image_prompt`, `prompt_upsampling`.
- `flux-pro-1.1-ultra`: `aspect_ratio`, `raw`, `image_prompt`, `image_prompt_strength`.
- `flux-dev`: zusätzlich `steps` 1–50 und `guidance` 1.5–5.
- `flux-pro-1.0-fill` (Inpainting): `image` (Pflicht) und `mask` (weiß = neu), `steps` 15–50, `guidance` 1.5–100.
- `flux-3-image` / `-klein`: `aspect_ratio` (viele), `resolution` (`768sq` … `4k`), `images`.

## Stability AI (`stability.ts`)

**Auth:** `Authorization: Bearer`, dazu `Accept: application/json`. Die Antwort ist dann `{ image, finish_reason, seed }`; `CONTENT_FILTERED` gilt als Fehler.

**Endpunkte (multipart):**
- `/v2beta/stable-image/generate/ultra`: `prompt`, `negative_prompt`, `aspect_ratio`, `seed`, `output_format`, `style_preset`, `image` + `strength`.
- `/generate/core`: dasselbe ohne Bild.
- `/generate/sd3`: `model` (`sd3.5-large`, `-large-turbo`, `-medium`), `mode` (`image-to-image`), `image`, `strength`, `cfg_scale` 1–10.
- `/v2beta/stable-image/edit/inpaint`: `image`, `mask` (weiß = neu), `prompt`, `negative_prompt`, `grow_mask`, `seed`, `style_preset`.

**Werte:**
- Seitenverhältnisse: 21:9, 16:9, 3:2, 5:4, 1:1, 4:5, 2:3, 9:16, 9:21.
- 17 Stile, von `enhance` bis `tile-texture`.

## fal.ai (`hosted.ts`)

**Auth:** `Authorization: Key <key>`.

**Ablauf (Queue):**
1. `POST https://queue.fal.run/<modell>` liefert `{ request_id, status_url, response_url, cancel_url }`.
2. `status_url` bis `COMPLETED` (vorher `IN_QUEUE`, `IN_PROGRESS`).
3. Danach `response_url` laden.
4. Bei Abbruch `PUT cancel_url`.

**Ergebnis** je Modell, meist `{ images: [{ url }], seed }`.

**Eingabe:**
- Live bestätigt (Docker-Smoke 2.17.0, 2026-10-15): Das Eingabeschema von `fal-ai/flux/dev` lädt über `fal.ai/api/openapi/queue/openapi.json` und ergibt freie Größen (`image_size`).
- Gemeinsame Felder: `prompt`, `negative_prompt`, `image_size` ({width, height}), `aspect_ratio`, `num_images`, `seed`, `num_inference_steps`, `guidance_scale`, `output_format`.
- Eingabebilder als Data-URI: `image_url` / `image_urls`, `mask_url`.
- Kennt der Server das Eingabeschema (`fal.ai/api/openapi/queue/openapi.json?endpoint_id=…`), sendet er nur dessen Felder.

## Replicate (`hosted.ts`)

**Auth:** `Authorization: Bearer`.

**Vorhersage starten:**
- `POST /v1/models/<owner>/<name>/predictions`, bei Versionen `POST /v1/predictions` mit `version`.
- Header `Prefer: wait=60`.

**Danach:**
- `urls.get` abfragen, bis `succeeded`.
- Weitere Zustände: `starting`, `processing`, `failed`, `canceled`.
- `output` ist eine URL, eine Liste davon oder ein Objekt.
- Abbruch über `urls.cancel`.

**Schema:** `GET /v1/models/<owner>/<name>` liefert `latest_version.openapi_schema` mit `components.schemas.Input`. Daraus liest der Server Fähigkeiten und erlaubte Felder (`capsFromSchema`).

**Formate:** `jpeg` geht als `jpg`.

## ComfyUI (`local.ts`)

**Checkpoints:** `GET /object_info/CheckpointLoaderSimple` (`ckpt_name`); Sampler und Scheduler aus `/object_info/KSampler`. Kombinationen kommen in zwei Formen: `[[…]]` oder `["COMBO", { options }]`.

**Eingabebild:** `POST /upload/image` (multipart: `image`, `type=input`, `overwrite`) liefert `{ name, subfolder }`.

**Auftrag:**
- `POST /prompt` mit `{ prompt: <Graph im API-Format>, client_id }` liefert `{ prompt_id, number, node_errors }`; bei Fehler 400 mit `error`.
- Abfragen: `GET /history/<id>`, bis `outputs` da sind. `status.status_str = error` zählt als Fehler.
- Bilder: `GET /view?filename&subfolder&type`.
- Abbruch: `POST /interrupt`.
- Fortschritt (wo erreichbar): Websocket `/ws?clientId=` mit `progress` {value, max}.

**Eingebaute Graphen:**
- txt2img: CheckpointLoaderSimple → CLIPTextEncode ×2 → EmptyLatentImage → KSampler → VAEDecode → SaveImage.
- img2img: über `VAEEncode`.
- Inpaint: Das Bild wird mit der Maske als Transparenz hochgeladen; `LoadImage` liefert den MASK-Ausgang an `VAEEncodeForInpaint`.

**Eigene Workflows** im API-Format (Export (API)) mit den Platzhaltern {{prompt}}, {{negative}}, {{width}}, {{height}}, {{seed}}, {{steps}}, {{cfg}}, {{sampler}}, {{scheduler}}, {{denoise}}, {{strength}}, {{batch}}, {{image}} und {{mask}}. Ein String, der nur aus einem Platzhalter besteht, bekommt den Typ des Werts.

## AUTOMATIC1111 / Forge / SD.Next (`local.ts`)

**Auth:** optional; ein Schlüssel der Form `nutzer:passwort` wird zu Basic-Auth (`--api-auth`).

**Modelle:** `GET /sdapi/v1/sd-models` (`title`), dazu `/sdapi/v1/samplers` und `/sdapi/v1/schedulers` (`name`).

**Erzeugen:** `POST /sdapi/v1/txt2img` mit
- `prompt`, `negative_prompt`, `width`, `height`, `steps`, `cfg_scale`, `sampler_name`, `scheduler`, `seed`, `batch_size`;
- `override_settings.sd_model_checkpoint` und `override_settings_restore_afterwards`.

**Bearbeiten:** `POST /sdapi/v1/img2img` mit `init_images`, `denoising_strength`, `mask` (weiß = neu), `mask_blur`, `inpainting_fill` und `inpaint_full_res`.

**Antwort:** `{ images: [base64], parameters, info }`; `info` ist ein JSON-Text mit `seed` und `all_seeds`.
- Bei mehreren Bildern kann zuerst ein Raster kommen; der Server nimmt die letzten n.
- Während der Arbeit liefert `GET /sdapi/v1/progress?skip_current_image=false` `progress` und `current_image` (Vorschau).
- Abbruch: `POST /sdapi/v1/interrupt`.

## Prüfliste für den ersten Live-Test je Dienst

1. Verbindung anlegen, „Testen“ und „Modelle holen“ (fal und Replicate: Modell per Name hinzufügen).
2. Ein Bild 1:1 mit Standardwerten, danach eins im Hochformat mit allen Reglern, die der Dienst anbietet.
3. Bearbeiten mit Referenzbild und mit Maske, wo der Dienst das kann.
4. Abbrechen während des Erzeugens: Der Auftrag beim Dienst endet (fal: cancel, Replicate: cancel, ComfyUI/WebUI: interrupt).
5. Fehler des Dienstes (falscher Key, Filter) erscheinen verständlich im Chat.
6. Ergebnis hier eintragen: Datum, Dienst, Modell, Befund.
