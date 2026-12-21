/** Administrative visit records never authorise restricted support. */
export function restrictedNdisGroup(code: string) {
  return new Set(["0104", "0107", "0110", "0114", "0115", "0118", "0127", "0128", "0131", "0132", "0137", "0138"]).has(code);
}
