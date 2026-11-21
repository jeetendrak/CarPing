# GitHub Actions Automated Deployment Setup

CarPing uses two GitHub Actions workflows in `.github/workflows/`:
1. **`ci.yml`** (`CarPing CI`): Runs TypeScript checking (`npm run lint`) and a production Vite build check (`npm run build`) on pull requests to `main` and pushes to non-`main` branches.
2. **`deploy-frontend.yml`** (`Deploy CarPing Frontend to Hostinger`): Builds the static React + Vite bundle (`dist/`) with `VITE_API_BASE_URL` and deploys it via strict SFTP to Hostinger (`https://carping.learncraft.in`) on every push to `main` or manual `workflow_dispatch`.

> The Render backend (`carping-api` via `render.yaml`) auto-deploys separately directly from pushes to `main` via Render's GitHub integration.

---

## 1. Hostinger SFTP Preparation (Do This Once)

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
