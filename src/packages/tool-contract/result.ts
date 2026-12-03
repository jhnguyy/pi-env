export function txt(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}
