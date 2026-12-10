// The one list of pi-durable extensions Alfred runs with: tools, prompt sections and hooks. The vault tools thread
// appends its extension here. Tests add more at runtime with `alfred.registry.install(...)`.
import type { Extension } from "@earendil-works/pi-durable";

export const extensions: Extension[] = [];
