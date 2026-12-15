/**
 * Every name the Icon component accepts must exist in the bundled MaterialCommunityIcons font.
 * A missing name renders as "?" on the device and nothing else complains: "cloud-cog" showed a
 * question mark on the cloud card of the welcome screen and of the settings, "calendar-repeat"
 * on the recurring events of the planner.
 */
export {};
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const glyphs: Record<string, number> = require('react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json');

const iconNames = (): string[] => {
  const src: string = fs.readFileSync(path.join(ROOT, 'src/components/Icon.tsx'), 'utf8');
  const start = src.indexOf('export type IconName');
  const block = src.slice(start, src.indexOf(';', start));
  return [...block.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
};

describe('Icon names', () => {
  it('are all in the bundled icon font', () => {
    const names = iconNames();
    expect(names.length).toBeGreaterThan(100);
    expect(names.filter((name) => glyphs[name] === undefined)).toEqual([]);
  });
});
