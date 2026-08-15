// src/icons/custom/IconSmartClick.tsx
import { IconClick, IconSparkles } from '@tabler/icons-react';

export function IconSmartClick({ size = 20 }: { size?: number }) {
  const badgeSize = Math.round(size * 0.6);

  return (
    <span style={{ position: 'relative', display: 'inline-flex', width: size, height: size }}>
      <IconClick size={size} />
      <span
        style={{
          position: 'absolute',
          bottom: -3,
          right: -5,
          background: '#000',
          border: '1px solid #333',
          borderRadius: '50%',
          width: badgeSize,
          height: badgeSize,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <IconSparkles size={Math.round(badgeSize * 0.65)} />
      </span>
    </span>
  );
}
