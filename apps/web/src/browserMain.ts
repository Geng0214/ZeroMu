import { installBrowserApi } from "./lib/browserApi";

installBrowserApi();
await import("./main");
