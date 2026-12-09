// UI fonts (bundled by Vite from @fontsource, latin subset only to keep the download small).
// Saira Stencil One = stencil headings + logotype · Barlow = body · Barlow Condensed = labels/buttons ·
// JetBrains Mono = every number.
import "@fontsource/saira-stencil-one/latin-400.css";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
import "@fontsource/barlow-condensed/latin-500.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-700.css";

/** Resolves when the UI faces are ready (or after 2.5 s, whichever first), so first paint has no font swap jank. */
export function fontsReady(): Promise<void> {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts?.load) return Promise.resolve();
  const want = [
    "400 1em 'Saira Stencil One'",
    "500 1em Barlow",
    "600 1em 'Barlow Condensed'",
    "700 1em 'Barlow Condensed'",
    "500 1em 'JetBrains Mono'",
  ];
  const all = Promise.all(want.map((f) => fonts.load(f).catch(() => []))).then(() => undefined);
  return Promise.race([all, new Promise<void>((r) => setTimeout(r, 2500))]);
}
