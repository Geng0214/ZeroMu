import axios from "axios";
import { registerApiLanguage } from "./i18n";

const assetClient = axios.create({ headers: { "x-toonflow-workspace": "1" } });
registerApiLanguage(assetClient);
export default assetClient;
