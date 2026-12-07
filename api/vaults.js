// GET  /api/vaults?network=&limit=           funded vaults made through PQVAULT, newest first
// GET  /api/vaults?network=&script_sha256=   one vault (and its withdrawal, if any)
// POST /api/vaults {op:"register"|"funding"} a browser counts its vault / reports its funding txid
import { handler, vaultsCore } from "./_lib.js";
export default handler(vaultsCore, { methods: ["GET", "POST"] });
