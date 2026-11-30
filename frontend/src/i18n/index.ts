import { en, type Translations } from "./en";
import { hi } from "./hi";
import type { Language } from "../types";

export function getT(lang: Language): Translations {
  return lang === "hi" ? hi : en;
}
