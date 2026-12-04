// Open the CSV importer (its per-app guides on top) the next time Bankroll > Import mounts: the empty results list's
// "Import from another app" (docs/catalogues/bankroll-standard 40) lands on it, not one tap short of it. A module of
// its own so the list can ask for it without pulling the lazily loaded BankrollDashboard into the main bundle.
let next = false;
export function openImportNext() { next = true; }
export function takeImportNext() { const v = next; next = false; return v; }
