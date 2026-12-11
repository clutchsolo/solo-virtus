import { useEffect, useState } from 'react';
import { LockedProfile } from '../account/AccountSettings';
import { useAccount } from '../account/useAccount';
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
  const account = useAccount();
  if (account.loading) return <p className="text-sm text-stone">Checking this profile…</p>;
  if (account.entry && account.access && !account.access.open) {
    return (
      <div className="space-y-6">
        <LockedProfile entry={account.entry} reason={account.access} online={account.online} />
        <p className="text-xs text-stone" data-testid="storage-status">
          Storage: {storage}. Data on this device is stored in the browser and is not encrypted by SOLO Virtus.
        </p>
      </div>
    );
  }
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
