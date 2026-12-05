import { t, type GalaxyShape } from '@vault/shared';
import { useSettings } from './settings';
import { useApp } from './store';

/** Name of a galaxy form in the UI language. */
export function galaxyShapeLabel(shape: GalaxyShape): string {
  switch (shape) {
    case 'spiral':
      return t('Spiralgalaxie');
    case 'barred':
      return t('Balkenspiralgalaxie');
    case 'irregular':
      return t('Irreguläre Galaxie');
    case 'elliptical':
      return t('Elliptische Galaxie');
    case 'ring':
      return t('Ringgalaxie');
  }
}

/** Effective galaxy form and low performance mode: the user's choice over the server's default. */
export function useGalaxyPrefs(): { shape: GalaxyShape; lowPerf: boolean } {
  const own = useSettings((s) => s.settings.galaxy);
  const serverShape = useApp((s) => s.info?.galaxyShape);
  const serverLow = useApp((s) => s.info?.galaxyLowPerf);
  return {
    shape: own.shape === 'server' ? (serverShape ?? 'spiral') : own.shape,
    lowPerf: own.lowPerf === 'server' ? !!serverLow : own.lowPerf === 'on',
  };
}
