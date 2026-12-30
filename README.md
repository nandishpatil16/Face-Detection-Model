# ClassLens — Classroom photo attendance

ClassLens helps college staff take attendance from one classroom photo. A teacher selects a class, subject and date, uploads or captures a photo, reviews the proposed attendance, corrects it, and confirms the saved register.

## Included

- Email/password and Google sign-in.
- Administrator and teacher roles, including the `/secretpanel` administration page.
- Class creation and deletion.
- Student enrolment with USN, roll number, consent, class selection and reference-photo upload.
- Student deletion and reference-photo management.
- On-device multi-face detection and ArcFace embeddings.
- Server-side template matching; saved face templates are never returned to the browser.
- Photo labels with student name, roll number and USN.
- Present proposals, absent candidates and Needs Review outcomes. A teacher must review and confirm before anything is finalized.
- Manual attendance for every student, including students without biometric consent.
- Dashboard, filters, daily/monthly reports, CSV export, printable reports and audit history.
- Private classroom-photo storage, upload validation and file-size limits.
- Matching-rule and routing tests.
- Complete SQL migration history and typed database definitions.

## Run locally

Requirements: Node.js 22 or newer and npm.

```bash
npm install
npm run dev
```

Open `http://localhost:8080`.

This package includes a `.env` file connected to the existing ClassLens backend, so the current accounts and records remain available. Keep that file private and do not publish it to a public repository. For another backend, copy `.env.example` to `.env` and fill in your own values.

### Verify the project

```bash
npm run typecheck
npm test
npm run build
```

### Run a production build

```bash
npm start
```

The production server listens on the port supplied by the hosting platform, or port 3000 locally. The build output is generated in `.output/` and is intentionally not included in the source ZIP.

## Backend setup

The application uses Supabase for authentication, Postgres, row-level security and private file storage.

1. Create a Supabase project.
2. Apply the SQL files in `drizzle/migrations/` in numeric order using the SQL editor or your migration tooling.
3. Enable email/password authentication. Enable Google authentication only if you want the Google button.
4. Add your local and production `/auth` URLs to the allowed authentication redirect URLs.
5. Set the environment variables shown in `.env.example` on the server.
6. Keep `SUPABASE_SERVICE_ROLE_KEY` server-only. Never expose it through a `VITE_` variable or browser code.

The included `.env` already contains the public connection settings for the existing backend. The service-role key is not included and must be configured as a server environment secret by the backend host. Admin operations require that key at runtime.

For schema work with Drizzle Kit, set `DATABASE_URL` to a Postgres connection string. Do not commit that credential.

## Face recognition

Everything runs on the teacher's device with InsightFace models through onnxruntime-web:

- **Detection:** SCRFD-10G. It finds every face and its 5 landmarks. Large photos are also scanned in overlapping tiles so small back-row faces are found; slow devices use fewer, larger tiles.
- **Recognition:** ArcFace ResNet-50 (trained on WebFace600K). Each face is aligned to the ArcFace template and turned into a 512-number template from the face and its mirrored copy.
- **Speed:** both models are 8-bit copies of InsightFace `buffalo_l` (`public/models`, 49 MB together instead of 191 MB). They run on the processor with multi-threaded WebAssembly on every device and give templates interchangeable with the full-size models. The site sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` to enable the threads (see `vite.config.ts` and `src/server.ts`)
- **Matching:** on the server, the whole photo is matched at once. Each student goes to their single most similar face, and a face that loses its first choice can still match its next one.

The site serves both models itself. They are downloaded once (49 MB) and kept by the browser. InsightFace publishes its models for non-commercial research use.

Similarity is cosine similarity. The default threshold is `0.3`: `>= 0.4` is proposed Present, `0.3–0.4` goes to Needs Review, and anything lower is unknown. In tests the same person scored 0.75–0.99 and different people about 0.0. Override it with the server variable `ARCFACE_THRESHOLD` only after testing with your own consented photos. Similarity scores are not probabilities.
Rules:

- A confident unique match is proposed Present.
- An uncertain match remains Needs Review.
- An enrolled student without a confident match is shown as an absent candidate, never finalized automatically.
- A student can match only once in a session.
- Teachers can always correct every record manually.
- Students without consent are always handled manually.

Saved templates use the current `MODEL_VERSION` (`arcface-r50-scrfd10g-v2`). Templates from the old MobileFaceNet model are ignored, so **upload new reference photos for every student once** after this upgrade.

## First use

1. Create the first staff account; it becomes the Administrator. Later accounts become Teachers.
2. Open **Classes** and create a class or section.
3. Open **Students**, add each student and record consent where applicable.
4. Upload one or more clear, front-facing reference photos for each consenting student. Photos are analysed and discarded; only templates are saved.
5. Open **Take attendance**, choose class, subject and date, then capture or upload a classroom photo.
6. Review every face and every student row, then choose **Confirm and save**.

Before rollout, test with one class of 30–80 consented students. Check false matches, missed faces in back rows, duplicates and performance on teachers' actual phones. No face model can guarantee perfect recognition; hidden, blurred or turned-away faces require manual review.

## Privacy and security

See `/privacy` in the app. Reference photos are not stored. Face templates are server-only. Classroom photos use private storage. Attendance and student changes are audit-logged. Access is controlled by authentication, roles and row-level security.

Administrators can view account email addresses and send password-reset links. Passwords cannot be viewed or exported.

## Project structure

- `src/routes/` — pages and signed-in workflows.
- `src/lib/face-engine.ts` — browser-only detection and embedding generation.
- `src/lib/matching.ts` — pure matching and proposal rules.
- `src/lib/recognition.functions.ts` — server-side template matching.
- `src/lib/admin.functions.ts` — administrator operations with server-side role checks.
- `drizzle/migrations/` — ordered database migrations.
- `src/integrations/supabase/` — browser, server and authentication clients.
- `src/lib/matching.test.ts` and `src/test/` — automated tests.

## Troubleshooting

- **Missing environment variable:** confirm all required values in `.env` and restart the development server.
- **Analysis cannot download the model:** connect to the internet for the first scan and try again.
- **Faces are not recognised:** upload new reference photos using the current model, then run recognition again from the session menu.
- **Google sign-in is rejected:** enable the provider and add the exact site `/auth` callback URL to allowed redirects.
- **Admin actions report missing server configuration:** configure `SUPABASE_SERVICE_ROLE_KEY` on the server; it is never a browser setting.

## Automatic SMS to parents (free)

When attendance is saved, ClassLens can text the parent of every absent student, for example
"Dear Parent, Adinath was absent for DBMS (BE - Sec B - 3rd) on 12-12-2026. -ClassLens".
The free way uses the open-source app **SMS Gateway for Android**: the SMS go out from an
Android phone's own SIM, using the plan's free SMS (most Indian plans include ~100 a day). Keep
that phone switched on with mobile data or Wi-Fi.

1. On the Android phone, download the latest APK from
   https://github.com/capcom6/android-sms-gateway/releases and install it (allow
   "Install unknown apps" for your browser when asked). Allow the SMS permission.
2. Open the app, switch on **Cloud server**, then tap **Start Service** and confirm **Sign Up**.
   A username and password appear in the Cloud server section.
3. In Vercel → the project → **Settings → Environment Variables**, add
   `SMSGATE_USERNAME` and `SMSGATE_PASSWORD` with those values (Production), then
   **Deployments → ⋯ → Redeploy**.
4. In the app, open a saved attendance session: the Parent alerts panel shows
   "Send SMS automatically when attendance is saved". It can be switched off per device.

Paid alternative (no phone needed): a Fast2SMS account with Quick API Access on and a one-time
₹100 recharge; set `FAST2SMS_API_KEY` instead. If both are set, the free phone app is used.
