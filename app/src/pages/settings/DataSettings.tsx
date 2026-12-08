import { useEffect, useState } from 'react';
import BackupRestore from './BackupRestore';
import { describeStorage } from './dataAccess';
import ProgramImport from './ProgramImport';
import V1Import from './V1Import';

// Settings → Data (O-2; M2a program import, M2b V1 import, backup and restore). Loaded lazily as one chunk.
export default function DataSettings() {
  const [storage, setStorage] = useState('Checking…');
  useEffect(() => {
    let live = true;
    const tick = () => void describeStorage().then((t) => live && setStorage(t));
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  return (
    <div className="space-y-6">
      <ProgramImport />
      <V1Import />
      <BackupRestore />
      <p className="text-xs text-stone" data-testid="storage-status">
        Storage: {storage}. Data on this device is stored in the browser and is not encrypted by SOLO Virtus.
      </p>
    </div>
  );
}
