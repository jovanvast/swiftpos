// js/logic.js — re-exports the shared pure business-logic module.
// The real implementation lives in ../shared/logic.js (imported unchanged by
// the server too), so pricing/discount/tax/validation rules can never drift
// between the client and server.
export * from "../shared/logic.js";
