import type { GameSettings } from '../core/types';

export interface SaveData {
  version: 1;
  savedAt: number;
  player: {
    position: [number, number, number];
    quaternion: [number, number, number, number];
  };
  timeOfDay: number;
  stats: {
    distanceKm: number;
    topSpeedKph: number;
    driftScore: number;
  };
}

const SAVE_KEY = 'horizon-drive.save.v1';
const SETTINGS_KEY = 'horizon-drive.settings.v1';

export class SaveSystem {
  load(): SaveData | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw) as SaveData;
      if (data?.version !== 1 || !data.player) return null;
      return data;
    } catch {
      return null;
    }
  }

  save(data: Omit<SaveData, 'version' | 'savedAt'>): boolean {
    try {
      const payload: SaveData = { ...data, version: 1, savedAt: Date.now() };
      localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  clear(): void {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      /* ignore */
    }
  }

  hasSave(): boolean {
    return this.load() !== null;
  }

  loadSettings(): GameSettings | null {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as GameSettings;
    } catch {
      return null;
    }
  }

  saveSettings(settings: GameSettings): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }
}
