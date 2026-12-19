import type { BlocklistAPI } from "./types";
import { prefersDark, readThemeSource, writeThemeSource } from "../ui/hooks";

export const nativeTheme: BlocklistAPI["nativeTheme"] = {
  async getInfo() {
    return { shouldUseDarkColors: prefersDark(), themeSource: readThemeSource() };
  },
  async setThemeSource(source) {
    writeThemeSource(source);
    return true;
  },
  async getShouldUseDarkColors() {
    return prefersDark();
  },
  async getThemeSource() {
    return readThemeSource();
  },
};
