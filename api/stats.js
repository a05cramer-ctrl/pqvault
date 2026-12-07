// GET /api/stats?network=main|testnet4 : the live board (see CONTRACT.md)
import { handler, statsCore } from "./_lib.js";
export default handler(statsCore);
