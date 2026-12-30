// Which business a signed in person works on. Phase 1: only Apex staff, so staff get "apex" and
// everyone else gets null (the routes then answer 403). The business never comes from the body
// or the address. The staff check is passed in (bsIsStaff from index.js).
export const SCHEDULER_BUSINESS = "apex";

export function socialBusinessOf(user, isStaff) {
    if (!user || typeof isStaff !== "function") { return null; }
    return isStaff(user) ? SCHEDULER_BUSINESS : null;
}
