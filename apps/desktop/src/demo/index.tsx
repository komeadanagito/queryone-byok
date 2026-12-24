import { installDemoApi } from "./api";

installDemoApi();

const params = new URLSearchParams(window.location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
const theme = params.get("theme") === "default-dark" ? "default-dark" : "default-light";

document.documentElement.dataset.platform = "macos";
localStorage.setItem("queryone-byok.locale", locale);
localStorage.setItem("queryone-byok.theme", theme);

void import("../index");
