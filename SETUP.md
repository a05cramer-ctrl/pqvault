# PQVAULT setup

1. Copy this folder to the PC, for example `C:\Users\a05cr\Desktop\pqvault`.
2. Install Node 22, Git and the GitHub CLI (`winget install GitHub.cli`), then run `gh auth login`.
3. Install WSL Ubuntu once. In an admin PowerShell run `wsl --install -d Ubuntu-24.04`, reboot, then open Ubuntu once and make a user.
4. Make a vast.ai account and add $10 of credit. Copy its API key.
5. In this folder: `powershell -ExecutionPolicy Bypass -File keys.ps1`. Paste the vast.ai key when it asks.
6. Put `web\dist\pqvault.js` and `web\dist\pqvault-pay.js` on the site. The API base is the URL keys.ps1 printed.
7. Test on testnet4 with a small amount:
   1. Create a vault.
   2. Deposit to it.
   3. Withdraw, paying $1 in SOL.
   4. Check that the job reaches `mined`.
8. Then mainnet.
9. After launching $PQV, put the CA in `SECRETS\pqv_mint.txt` and run keys.ps1 again. That turns on buy and burn.

To stop new withdrawals, set `JOBS_PAUSED=1` in Vercel env and in `SECRETS\worker.env`, then restart the "PQVAULT worker" task.

To resend a refused spend's exact bytes, run `node worker\worker.js resubmit <job id>`.

Logs are in `logs\worker.log`.
