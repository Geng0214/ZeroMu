import { createApp } from "vue";
import "@vue-flow/core/dist/style.css";
import "@vue-flow/core/dist/theme-default.css";
import stagingApp from "./stagingApp.vue";
import sharedPage from "./sharedPage.vue";

createApp(location.pathname.startsWith("/share/") ? sharedPage : stagingApp).mount("#app");
