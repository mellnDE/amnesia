import { describe, expect, it } from 'vitest';
import { GALAXY_CLUSTERS } from '../src/components/galaxy';
import { GALAXY_EN, galaxyLabel } from '../src/components/galaxy-labels';

const labels = GALAXY_CLUSTERS.flat();

describe('galaxy labels', () => {
  it('translates only names that exist in the galaxy', () => {
    for (const key of Object.keys(GALAXY_EN)) expect(labels, key).toContain(key);
  });

  it('has an English name for every name with German letters', () => {
    for (const label of labels.filter((l) => /[äöüßÄÖÜ]/.test(l))) expect(GALAXY_EN[label], label).toBeTruthy();
  });

  it('keeps German for German and translates for English', () => {
    expect(galaxyLabel('Zweites Frühstück', 'de')).toBe('Zweites Frühstück');
    expect(galaxyLabel('Zweites Frühstück', 'en')).toBe('Second Breakfast');
    expect(galaxyLabel('Du kommst nicht vorbei!', 'en')).toBe('You shall not pass!');
    expect(galaxyLabel('Vault', 'en')).toBe('Vault');
    expect(galaxyLabel('Order 66', 'en')).toBe('Order 66');
  });
});
