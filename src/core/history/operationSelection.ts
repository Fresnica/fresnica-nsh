import {signal} from "nsh";
// Scope set at navigation admission. Even identical operation IDs on another
// network/address must not expose cached detail from the former selection.
export const selectionScope=signal<string|null>(null);
