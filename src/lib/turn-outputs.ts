// The files of a turn worth showing under its answer (components/TurnOutputs):
// pictures it made or changed and its HTML pages, by absolute path. Pure.
import type { TurnMeta } from "../api";

const PICTURE = /\.(svg|png|jpe?g|gif|webp)$/i;
const PAGE = /\.html?$/i;

export function turnOutputs(meta: TurnMeta, max = { pictures: 4, pages: 3 }): { pictures: string[]; pages: string[] } {
  if (meta.reverted || !meta.workdir) return { pictures: [], pages: [] };
  const dir = meta.workdir.replace(/[\\/]+$/, "");
  const live = (meta.files ?? []).filter((f) => f.status !== "D");
  const abs = (p: string) => `${dir}/${p}`;
  return {
    pictures: live.filter((f) => PICTURE.test(f.path)).slice(0, max.pictures).map((f) => abs(f.path)),
    pages: live.filter((f) => PAGE.test(f.path)).slice(0, max.pages).map((f) => abs(f.path)),
  };
}
