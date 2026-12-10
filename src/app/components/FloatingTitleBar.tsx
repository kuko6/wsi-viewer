import { useEffect } from 'react'
import { IconPictureInPictureOff } from '@tabler/icons-react'
import { IS_MAC } from '../lib/platform'
import { usePaneWindow } from '../paneWindow'
import { SplitMenuButton } from './TabBar'

// A floating window's title bar, drawn by its pane in place of the tab
// strip: the window holds one image, so it shows that image's name and the
// split menu, plus a button that puts the image back into the main window
// (highlighted like the maximized split's Restore button). On macOS the window has no native title bar
// (electron/main.ts), like the main window: this bar moves it, leaves room
// for the inset traffic lights and shows the name. Other platforms keep
// their native frame, which shows the document title, so the bar carries
// the menu only, as the main TitleBar does there.
export function FloatingTitleBar(props: {
  name: string
  menuOpen: boolean
  onOpenMenu: (anchor: HTMLElement) => void
  onDock: () => void
}) {
  const paneWindow = usePaneWindow()
  useEffect(() => {
    paneWindow.document.title = props.name
  }, [paneWindow, props.name])

  return (
    <header
      className={`app-titlebar app-floating-titlebar${IS_MAC ? ' inset' : ''}`}
    >
      <div className="app-titlebar-main">
        {IS_MAC && <span className="app-titlebar-title">{props.name}</span>}
        <div className="app-titlebar-actions">
          <button
            type="button"
            className="app-icon-button selected"
            aria-label="Put back into the main window"
            aria-pressed="true"
            title="Put back into the main window"
            onClick={props.onDock}
          >
            <IconPictureInPictureOff aria-hidden="true" size={16} />
          </button>
          <SplitMenuButton
            iconSize={16}
            open={props.menuOpen}
            onOpen={props.onOpenMenu}
          />
        </div>
      </div>
    </header>
  )
}
