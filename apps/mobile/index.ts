import { registerRootComponent } from "expo";
import { App } from "./src/App";
import { defineNewsTask } from "./src/notifications";

defineNewsTask();
registerRootComponent(App);
