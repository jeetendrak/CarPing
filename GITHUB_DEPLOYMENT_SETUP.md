# Automated Deployment Setup (Hostinger Premium + Render)

CarPing uses two GitHub Actions workflows in `.github/workflows/`:
1. **`ci.yml`** (`CarPing CI`): Runs TypeScript checking (`npm run lint`) and a production Vite build check (`npm run build`) on pull requests to `main` and pushes to non-`main` branches.
2. **`deploy-frontend.yml`** (`Deploy CarPing Frontend to Hostinger`): On every push to `main`:
   - Automatically builds the static production bundle (`dist/`, including `.htaccess` and bundled images).
   - **Publishes the ready-to-serve static files directly to the `hostinger-deploy` branch** (zero SFTP secrets needed!).
   - Also pushes via SFTP to `public_html/carping` automatically if SFTP secrets are configured.

> The Render backend (`carping-api` via `render.yaml`) auto-deploys separately directly from pushes to `main` via Render's GitHub integration.

---

## Option A (Simplest — No SSH/SFTP Secrets): Hostinger Git Auto-Deploy

Why did Hostinger show a blank page when connected to `main`? Because **Hostinger Premium** is static Apache hosting (no Node.js build runner), so pulling `main` puts raw `.tsx` source files into `public_html/carping` instead of compiled `dist/` files.

Using the auto-generated **`hostinger-deploy`** branch solves this completely:
1. Push your code from Google AI Studio to **`main`** on GitHub (just once or anytime you edit).
2. Wait ~60 seconds for the **Deploy CarPing Frontend to Hostinger** workflow in GitHub **Actions** to finish creating/updating the **`hostinger-deploy`** branch.
3. In **Hostinger hPanel → Advanced → Git**:
   - **Repository**: Your GitHub CarPing repo URL
   - **Branch**: `hostinger-deploy`  *(IMPORTANT: NOT `main`!)*
   - **Directory / Install Path**: `public_html/carping` (or `carping` if Hostinger scopes relative to `public_html` — check your `carping.learncraft.in` subdomain folder)
4. Click **Auto Deployment** in Hostinger hPanel, copy the Webhook URL, and paste it in **GitHub Repo → Settings → Webhooks → Add webhook** (`application/json`, Just the `push` event).

From now on, whenever you push from Google AI Studio to GitHub `main`:
- GitHub Actions runs `npm run build` automatically and updates `hostinger-deploy` with **only** the built static files (`index.html`, `.htaccess`, `assets/*`).
- Hostinger automatically pulls `hostinger-deploy` straight into `public_html/carping`.
- **Zero downloads, zero VS Code, zero manual `npm run build`, and zero manual uploads!**

> **Note:** In GitHub → **Settings → Actions → General → Workflow permissions**, ensure **Read and write permissions** is enabled so GitHub Actions can push the `hostinger-deploy` branch.

---

## Option B (Optional Direct SFTP): Hostinger SFTP Preparation

If you prefer GitHub Actions to upload `dist/` directly via SFTP without Hostinger Git:

1. Log in to **Hostinger hPanel** → select hosting for `learncraft.in`.
2. Ensure your subdomain **`carping.learncraft.in`** is created under **Domains → Subdomains** with its **Custom Folder** set to `public_html/carping` (verify the exact directory path shown by Hostinger; on some plans it is `domains/learncraft.in/public_html/carping`).
3. Confirm SFTP / SSH details in hPanel → **Advanced → SSH Access** (or **Files → FTP Accounts**):
   - **Host / IP** (e.g., `145.xxx.xxx.xxx` or `ftp.learncraft.in`)
   - **Port**: `65002` (Hostinger's standard SSH/SFTP port)
   - **Username** (e.g., `u123456789`)
4. **Generate a dedicated SSH keypair** on your local machine (recommended over password auth):
   ```bash
   ssh-keygen -t ed25519 -C "github-actions-carping-hostinger" -f ~/.ssh/carping_hostinger_deploy -N ""
   ```
   - Upload/paste the **public key** (`cat ~/.ssh/carping_hostinger_deploy.pub`) into Hostinger hPanel → **SSH Access → Manage SSH Keys**.
   - Keep the **private key** (`cat ~/.ssh/carping_hostinger_deploy`) ready for the GitHub Secret `HOSTINGER_SFTP_PRIVATE_KEY`.
5. **Fetch the exact SSH host key fingerprint** for strict host key verification (never disable `StrictHostKeyChecking`):
   ```bash
   ssh-keyscan -p 65002 <HOSTINGER_SFTP_HOST>
   ```
   Copy all returned output lines (e.g., `ssh-ed25519 AAAAC3...` / `ecdsa-sha2-nistp256 ...`) into `HOSTINGER_SFTP_KNOWN_HOSTS`.

---

## 2. Configure GitHub Repository Variables & Secrets

Open your GitHub repository → **Settings → Secrets and variables → Actions**.

### A. Repository Variables (Actions → Variables tab)
- **`VITE_API_BASE_URL`** (Required)
  - Value: `https://api.carping.learncraft.in`
  - Must use `https://`, with **no** trailing `/` and **no** `/api` suffix.
- **`HOSTINGER_SFTP_PORT`** (Optional)
  - Value: `65002` (defaults to `65002` if omitted).

### B. Repository Secrets (Actions → Secrets tab)
- **`HOSTINGER_SFTP_HOST`**: Hostinger SFTP server hostname or IP.
- **`HOSTINGER_SFTP_USER`**: Hostinger SFTP username.
- **`HOSTINGER_DEPLOY_PATH`**: Exact remote path to the CarPing subdomain folder:
  - Example: `public_html/carping` (or `domains/learncraft.in/public_html/carping` if Hostinger uses a domain-prefixed home structure).
  - **Important Safety Guard:** The workflow explicitly refuses to run if `HOSTINGER_DEPLOY_PATH` is `/`, `.`, `~`, or `public_html` root. This guarantees the parent WordPress site at `https://learncraft.in` can never be overwritten.
- **`HOSTINGER_SFTP_KNOWN_HOSTS`**: Output from `ssh-keyscan -p 65002 <HOSTINGER_SFTP_HOST>`.
- **`HOSTINGER_SFTP_PRIVATE_KEY`**: Contents of `~/.ssh/carping_hostinger_deploy` (preferred).
- *(Fallback only if not using SSH key)* **`HOSTINGER_SFTP_PASSWORD`**: SFTP account password.

---

## 3. Deploy Path Safety & Non-Destructive Upload

During every deployment run, `.github/workflows/deploy-frontend.yml`:
1. Validates `VITE_API_BASE_URL` is a clean HTTPS origin.
2. Verifies `HOSTINGER_DEPLOY_PATH` points strictly inside a `public_html/...` subdirectory (not WordPress root).
3. Runs `npm ci`, `npm run lint`, and `npm run build` with `NODE_ENV=production`.
4. Verifies `dist/index.html` and `dist/.htaccess` exist and asserts no `.env*`, service account JSONs, `server.ts`, or backend secret names leaked into `dist/`.
5. Uploads files from `dist/` via OpenSSH `sftp` using `StrictHostKeyChecking=yes` and `-mkdir` / `put` **without** `--delete` or mirroring deletions, leaving all unrelated folders and parent `learncraft.in` WordPress files untouched.

---

## 4. Triggering & Monitoring Deployments

- **Automatic deploy:** Any commit pushed or merged to `main` triggers `Deploy CarPing Frontend to Hostinger` (and Render backend auto-deploy).
- **Manual redeploy:** In GitHub → **Actions → Deploy CarPing Frontend to Hostinger → Run workflow** (`main` branch).
- **Reading logs:**
  - Click the running/completed workflow run in **Actions → Build & Deploy Static Frontend (carping.learncraft.in)**.
  - Check **Validate deployment configuration & protect WordPress root** if a secret or `HOSTINGER_DEPLOY_PATH` check fails.
  - Check **Verify build output & secret hygiene** if TypeScript or build output validation fails.
  - Check **Upload dist/ to Hostinger CarPing directory via SFTP** if SSH key permissions, port `65002`, or `known_hosts` verification needs adjustment.
