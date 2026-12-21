import "server-only";
/** Phone routing metadata never grants access to private owner tools. */
export function ownerPhoneReadTools(): never[] { return []; }
export function ownerPhoneToolDefinitions(): never[] { return []; }
export function parseOwnerPhoneTool(_name: string, _args: unknown): null { return null; }
