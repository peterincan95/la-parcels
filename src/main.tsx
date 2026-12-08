import "@fontsource/roboto/300.css";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import "@fontsource/roboto-condensed/300.css";
import "@fontsource/roboto-condensed/700.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { COPY } from "./strings.js";
import "./styles.css";

document.title = COPY.pageTitle;
createRoot(document.getElementById("root")!).render(<App />);
