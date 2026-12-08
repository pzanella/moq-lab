import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { forcedProtocol, restrictProtocols } from "./lib/protocol.js";
import { forcesWebSocket, hideWebTransport } from "./lib/transport.js";
import "./index.css";

// Before the first render, so no MoQ session has started yet.
if (forcesWebSocket(window.location.search)) hideWebTransport();
const protocol = forcedProtocol(window.location.search);
if (protocol) restrictProtocols(protocol);

createRoot(document.getElementById("root")).render(
    <StrictMode>
        <App />
    </StrictMode>,
);
