// GET /api/quote?network=main&mint=SOL|<token mint> : what one withdrawal costs right now
import { handler, quoteCore } from "./_lib.js";
export default handler(quoteCore);
