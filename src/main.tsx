// Must stay the first import: it has to run before react-dom evaluates.
import { restoreConsoleTimeStamp } from "./reactPerformanceTracks";
import ReactDOM from "react-dom/client";
import App from "./minimal/MinimalApp.tsx";
import "./minimal/minimal.css";

restoreConsoleTimeStamp();

// Deliberately NOT wrapped in <StrictMode>: its dev-only double-mount
// violates the pane pool's single-mount assumption (the unmount cleanup
// marks all pane runtimes dead, and the surviving refs never re-provision).
// Making the pool idempotent for a mode that is a no-op in production
// isn't worth it; see useMinimalPanePool.ts's teardown contract.
ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
