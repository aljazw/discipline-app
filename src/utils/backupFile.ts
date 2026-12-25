import { NativeModules } from 'react-native';

const { BackupFile } = NativeModules;

export interface SavedCounts {
    tracks: number;
    surveys: number;
    /** Track or survey files that were damaged and left out. */
    unreadable: number;
}

/** Lets the user pick where to save `content`, with the saved tracks and surveys if asked. Null if they cancel. */
export const saveBackupFile = async (
    fileName: string,
    content: string,
    include: { tracks: boolean; surveys: boolean },
): Promise<SavedCounts | null> => {
    const raw = await BackupFile.save(fileName, content, include.tracks, include.surveys);
    return typeof raw === 'string' ? JSON.parse(raw) : null;
};

/** Lets the user pick a backup file; its text without tracks and surveys, and how many of those it holds. Null if they cancel. */
export const openBackupFile = async (): Promise<{ text: string; tracks: number; surveys: number } | null> => {
    const raw = await BackupFile.open();
    return typeof raw === 'string' ? JSON.parse(raw) : null;
};

/** Adds the opened file's tracks and surveys. `kept` were on the phone already. */
export const importBackupMaps = async (): Promise<SavedCounts & { kept: number }> => JSON.parse(await BackupFile.importMaps());

/** The opened file isn't going to be imported. */
export const discardBackupFile = () => BackupFile.discard();
