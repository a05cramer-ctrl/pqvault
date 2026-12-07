# PQVAULT setup - run from this folder:  powershell -ExecutionPolicy Bypass -File keys.ps1
# Does everything except sending SOL: fee wallet, Neon database + schema, the GPU grind box in WSL
# (Fireblocks pqb pinned, vast.ai key, SSH key), worker env file, Vercel API + deploy, GitHub repo +
# 10-minute backstop, and the always-on worker as a hidden Windows scheduled task.
# Safe to run again: it reuses SECRETS\ and only asks for what is missing. Nothing secret is printed.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
function Step($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }
function Need($cmd, $hint) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Write-Host "Missing: $cmd. $hint" -ForegroundColor Red; exit 1 } }
function Plain($secure) { [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)) }
function SaveJson($obj, $path) { $obj | ConvertTo-Json -Depth 5 | Set-Content -Encoding ascii $path }
function ToWsl($p) { $full = (Resolve-Path $p).Path; return "/mnt/" + $full.Substring(0,1).ToLower() + ($full.Substring(2) -replace "\\", "/") }

Need node "Install Node 22 from https://nodejs.org and run this again."
Need npx  "Install Node 22 from https://nodejs.org and run this again."
Need git  "Install Git from https://git-scm.com and run this again."
$nodeExe = (Get-Command node).Source

New-Item -ItemType Directory -Force -Path SECRETS, work, logs | Out-Null
$repo = "a05cramer-ctrl/pqvault"

Step "Installing packages"
npm ci --no-audit --no-fund | Out-Null
Push-Location worker
npm ci --no-audit --no-fund | Out-Null
Pop-Location

Step "Helius key from your api folder"
$apiTxt = "C:\Users\$env:USERNAME\Desktop\api\api.txt"
if (-not (Test-Path $apiTxt)) { $apiTxt = Join-Path $HOME "Desktop\api\api.txt" }
if (-not (Test-Path $apiTxt)) { Write-Host "Can't find $apiTxt" -ForegroundColor Red; exit 1 }
$heliusKey = ""
$heliusUrl = ""
foreach ($l in (Get-Content $apiTxt)) {
  if ($l -match "(https://[^\s""']*helius-rpc\.com[^\s""']*)") { $heliusUrl = $Matches[1]; break }
  if ($l -match "^\s*helius[\w ]*\s*[:=]\s*(\S+)\s*$") {
    $v = $Matches[1].Trim()
    if ($v -match "^https?://") { $heliusUrl = $v } else { $heliusKey = $v }
    break
  }
}
if ($heliusKey -and -not $heliusUrl) { $heliusUrl = "https://mainnet.helius-rpc.com/?api-key=$heliusKey" }
if (-not $heliusUrl) { Write-Host "No Helius line in api.txt (expected 'Helius: <key>', 'HELIUS=<key>' or a helius-rpc.com URL)" -ForegroundColor Red; exit 1 }
Write-Host "Helius found."

Step "Fee wallet (made once, kept in SECRETS\wallets.json)"
$wf = "SECRETS\wallets.json"
if (-not (Test-Path $wf)) {
@'
import { createRequire } from "module";
const require = createRequire(process.cwd() + "/worker/package.json");
const { Keypair } = require("@solana/web3.js");
const bs58 = require("bs58").default ?? require("bs58");
const f = Keypair.generate();
process.stdout.write(JSON.stringify({ FEE_WALLET_PUBKEY: f.publicKey.toBase58(), FEE_WALLET_SECRET: bs58.encode(f.secretKey) }, null, 2));
'@ | Set-Content -Encoding ascii SECRETS\mk.mjs
  node SECRETS\mk.mjs | Set-Content -Encoding ascii $wf
  Remove-Item SECRETS\mk.mjs
  Write-Host "New fee wallet made. Back up SECRETS\ somewhere safe (it holds the key)." -ForegroundColor Yellow
} else { Write-Host "Using existing $wf" }
$W = Get-Content $wf -Raw | ConvertFrom-Json
Write-Host "Fee wallet: $($W.FEE_WALLET_PUBKEY)"

Step "Database (Neon - a browser window may open to log in)"
$dbf = "SECRETS\database_url.txt"
if (-not (Test-Path $dbf)) {
  $proj = npx -y neonctl@latest projects create --name pqvault --output json | ConvertFrom-Json
  $conn = $proj.connection_uris[0].connection_uri
  if (-not $conn) { $conn = (npx -y neonctl@latest connection-string --project-id $proj.project.id --pooled) | Select-Object -Last 1 }
  $conn.Trim() | Set-Content -Encoding ascii $dbf
}
$db = (Get-Content $dbf -Raw).Trim()
$env:DATABASE_URL = $db
Push-Location worker
node worker.js schema
Pop-Location
Remove-Item Env:\DATABASE_URL

Step "GPU grind box (WSL + Fireblocks pqb, pinned)"
$grindCmd = ""
$verifyCmd = ""
$distro = ""
$wslOk = $false
if (Get-Command wsl.exe -ErrorAction SilentlyContinue) {
  $names = @((wsl.exe -l -q) -replace "`0", "" | Where-Object { $_.Trim() -ne "" } | ForEach-Object { $_.Trim() })
  $distro = ($names | Where-Object { $_ -like "Ubuntu*" } | Select-Object -First 1)
  if (-not $distro -and $names.Count) { $distro = $names[0] }
}
if (-not $distro) {
  Write-Host "No WSL Linux found. The GPU grind needs it (Fireblocks' fleet code is Linux-only; your AMD card cannot run the CUDA grinder, so it rents NVIDIA cards on vast.ai)." -ForegroundColor Yellow
  Write-Host "  1. Open PowerShell as administrator:  wsl --install -d Ubuntu-24.04"
  Write-Host "  2. Reboot, open Ubuntu once and make a user"
  Write-Host "  3. Run keys.ps1 again"
  Write-Host "Everything else is set up now; paid withdrawals wait in the queue until the grind box exists."
} else {
  Write-Host "Using WSL distro: $distro"
  $grindWsl = ToWsl "grind"
  # not captured, so sudo can ask for the Ubuntu password if packages are missing
  wsl.exe -d $distro -- bash "$grindWsl/setup-wsl.sh" install "$grindWsl"
  if ($LASTEXITCODE -ne 0) { Write-Host "WSL setup failed (see above). Fix it and run keys.ps1 again." -ForegroundColor Red; exit 1 }
  $info = (wsl.exe -d $distro -- bash "$grindWsl/setup-wsl.sh" info | Select-Object -Last 1) | ConvertFrom-Json
  $runSh = $info.run
  Write-Host "pqb installed in WSL ($runSh)"
  $vf = "SECRETS\vast_api_key.txt"
  if (-not (Test-Path $vf)) {
    $k = (Plain (Read-Host "vast.ai API key (https://cloud.vast.ai/manage-keys/ -> API keys) - Enter to skip for now" -AsSecureString)).Trim()
    if ($k) { $k | Set-Content -Encoding ascii $vf }
  }
  if (Test-Path $vf) {
    $vk = (Get-Content $vf -Raw).Trim()
    $vk | wsl.exe -d $distro -- bash "$grindWsl/setup-wsl.sh" store-vast-key | Out-Null
    # the boxes are reached over SSH: put the grind box's public key on the vast.ai account
    try {
      $body = @{ ssh_key = $info.ssh_pub } | ConvertTo-Json -Compress
      Invoke-RestMethod -Method Post -Uri "https://console.vast.ai/api/v0/ssh/" -Headers @{ Authorization = "Bearer $vk" } -ContentType "application/json" -Body $body | Out-Null
      Write-Host "SSH key added to your vast.ai account." -ForegroundColor Green
    } catch {
      Write-Host "Could not add the SSH key by API ($($_.Exception.Message)). Paste this at https://cloud.vast.ai/manage-keys/ (SSH keys):" -ForegroundColor Yellow
      Write-Host "  $($info.ssh_pub)"
    }
    Write-Host "Put credit on vast.ai (about `$5 per withdrawal is plenty; average is about `$2-3)." -ForegroundColor Yellow
  } else {
    Write-Host "No vast.ai key yet: withdrawals wait until you run keys.ps1 again with one." -ForegroundColor Yellow
  }
  $chk = (wsl.exe -d $distro -- bash "$grindWsl/setup-wsl.sh" check | Select-Object -Last 1) | ConvertFrom-Json
  Write-Host "Grind box: run.sh=$($chk.run) vast_key=$($chk.vast_key) ssh_key=$($chk.ssh_key) core_verify=$($chk.core_oracle)"
  $grindCmd = "wsl.exe -d $distro -- $runSh grind --job {job} --max-usd {max_usd}"
  $verifyCmd = "wsl.exe -d $distro -- $runSh verify --tx {tx} --spk {spk} --amount {amount}"
  $wslOk = $true
}

Step "Settings (Enter keeps the default)"
$xf = "SECRETS\settings.json"
$X = [ordered]@{}
if (Test-Path $xf) { (Get-Content $xf -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $X[$_.Name] = $_.Value } }
$asks = [ordered]@{
  SPEND_PRICE_USD       = @("Price of one mainnet withdrawal in USD", "19")
  TESTNET_PRICE_USD     = @("Price of one testnet4 withdrawal in USD", "1")
  GRIND_MAX_USD_PER_JOB = @("Most GPU dollars one withdrawal may use before it stops for you", "40")
  BURN_PCT              = @("Percent of fee-wallet SOL above the reserve that buys + burns PQV", "100")
  FEE_RESERVE_SOL       = @("SOL always kept in the fee wallet", "0.05")
}
foreach ($k in $asks.Keys) {
  if (-not $X.Contains($k)) {
    $a = (Read-Host "$($asks[$k][0]) [$($asks[$k][1])]").Trim()
    if (-not $a) { $a = $asks[$k][1] }
    $X[$k] = $a
  }
}
SaveJson $X $xf
$mintFile = "SECRETS\pqv_mint.txt"
$pqvMint = ""
if (Test-Path $mintFile) { $pqvMint = (Get-Content $mintFile -Raw).Trim() }

$lines = @(
  "DATABASE_URL=$db",
  "SOLANA_RPC_URL=$heliusUrl",
  "FEE_WALLET_PUBKEY=$($W.FEE_WALLET_PUBKEY)",
  "FEE_WALLET_SECRET=$($W.FEE_WALLET_SECRET)",
  "PQV_MINT=$pqvMint",
  "PQV_WORK_DIR=$(Join-Path $PSScriptRoot 'work')",
  "GRIND_CMD=$grindCmd",
  "VERIFY_CMD=$verifyCmd"
)
foreach ($k in $X.Keys) { $lines += "$k=$($X[$k])" }
$keep = @()
if (Test-Path SECRETS\worker.env) { $keep = @(Get-Content SECRETS\worker.env | Where-Object { $_ -match "^JOBS_PAUSED=" }) }
$lines += $keep
$lines | Set-Content -Encoding ascii SECRETS\worker.env
Write-Host "Worker settings in SECRETS\worker.env"

Step "Worker dry pass (reads only)"
Push-Location worker
$prevErr = $ErrorActionPreference; $ErrorActionPreference = "Continue"
node worker.js --once 2> ..\SECRETS\once.log | Out-Null
if ($LASTEXITCODE -eq 0) { Write-Host "Worker pass ok." -ForegroundColor Green } else { Write-Host "Worker pass failed, see SECRETS\once.log" -ForegroundColor Red }
$ErrorActionPreference = $prevErr
Pop-Location

Step "Vercel API (log in if asked)"
npx -y vercel@latest link --yes --project pqvault
$envs = [ordered]@{ DATABASE_URL = $db; SOLANA_RPC_URL = $heliusUrl; FEE_WALLET_PUBKEY = $W.FEE_WALLET_PUBKEY; SPEND_PRICE_USD = $X["SPEND_PRICE_USD"]; TESTNET_PRICE_USD = $X["TESTNET_PRICE_USD"] }
foreach ($k in $envs.Keys) {
  npx -y vercel@latest env rm $k production --yes 2>$null | Out-Null
  $envs[$k] | npx -y vercel@latest env add $k production | Out-Null
}
$out = (npx -y vercel@latest --prod --yes 2>&1) | Out-String
$url = ""
if ($out -match "Aliased:\s+(https://\S+)") { $url = $Matches[1] }
if (-not $url) { $m = [regex]::Matches($out, "https://[a-z0-9-]+\.vercel\.app"); if ($m.Count) { $url = $m[$m.Count-1].Value } }
if (-not $url) { Write-Host "Could not read the deploy URL. Output:" -ForegroundColor Red; Write-Host $out } else {
  $dom = (Read-Host "Your domain for PQVAULT, e.g. pqvault.fun (Enter to skip)").Trim()
  if ($dom) { npx -y vercel@latest domains add $dom pqvault 2>&1 | Out-Null; $url = "https://$dom"; Write-Host "Domain added. Point its DNS at Vercel (A 76.76.21.21) if Vercel asks." -ForegroundColor Yellow }
  Write-Host "API live: $url/api/stats" -ForegroundColor Green
}

Step "GitHub repo + 10-minute backstop"
if (Get-Command gh -ErrorAction SilentlyContinue) {
  if (-not (Test-Path .git)) { git init -q; git branch -M main }
  git add -A; git commit -qm "PQVAULT" 2>$null
  $exists = $true; gh repo view $repo 2>$null | Out-Null; if ($LASTEXITCODE -ne 0) { $exists = $false }
  if (-not $exists) { gh repo create $repo --public --source . --push }
  else { git remote remove origin 2>$null; git remote add origin "https://github.com/$repo.git"; git fetch -q origin main; git reset -q --soft origin/main; git add -A; git commit -qm "PQVAULT setup" 2>$null; git push -u origin HEAD:main }
  # secrets go to gh through stdin, read from SECRETS\ - never printed or passed as arguments
  (Get-Content $dbf -Raw).Trim() | gh secret set DATABASE_URL -R $repo | Out-Null
  $heliusUrl | gh secret set SOLANA_RPC_URL -R $repo | Out-Null
  gh variable set FEE_WALLET_PUBKEY -R $repo -b $W.FEE_WALLET_PUBKEY
  Write-Host "Repo pushed, backstop runs every 10 min (no grind, no fee-wallet key there)." -ForegroundColor Green
} else {
  Write-Host "GitHub CLI not found. Install it (winget install GitHub.cli), run 'gh auth login', then run this script again." -ForegroundColor Yellow
}

Step "Always-on worker (Windows scheduled task 'PQVAULT worker')"
$workerDir = Join-Path $PSScriptRoot "worker"
$vbs = Join-Path $workerDir "run-hidden.vbs"
@"
' Starts the PQVAULT worker without a console window and hands its exit code to Task Scheduler.
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$workerDir"
WScript.Quit sh.Run("""$nodeExe"" worker.js", 0, True)
"@ | Set-Content -Encoding ascii $vbs
$taskName = "PQVAULT worker"
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbs`"" -WorkingDirectory $workerDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Worker running in the background (starts at every logon, restarts if it crashes). Log: logs\worker.log" -ForegroundColor Green
$awake = (Read-Host "Keep this PC from sleeping while plugged in, so grinds and payments keep moving? y/N").Trim()
if ($awake -eq "y" -or $awake -eq "Y") { powercfg /change standby-timeout-ac 0; Write-Host "Sleep on AC power turned off." }

Step "Done. What is left for you"
Write-Host "  - SOL: nothing needed. Payments land in the fee wallet $($W.FEE_WALLET_PUBKEY)"
Write-Host "    (keep ~0.05 SOL there for burn transaction fees once PQV_MINT is set)."
if (-not $wslOk) { Write-Host "  - Install WSL Ubuntu (steps above), then run keys.ps1 again: needed for withdrawals." -ForegroundColor Yellow }
Write-Host "  - vast.ai: credit on the account (withdrawals rent GPUs there)."
Write-Host "  - Site: copy web\dist\pqvault.js and web\dist\pqvault-pay.js into the site, API base: $url"
Write-Host "  - Test on testnet4 first (TESTNET_PRICE_USD), then mainnet."
Write-Host "Kill switch: add JOBS_PAUSED=1 to SECRETS\worker.env and restart the task; set JOBS_PAUSED=1 on Vercel to stop new withdrawals."
Write-Host "After you launch `$PQV: put the CA in SECRETS\pqv_mint.txt and run keys.ps1 again (turns on buy + burn)." -ForegroundColor Cyan
