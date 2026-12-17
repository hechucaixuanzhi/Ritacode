import { createRoot } from 'react-dom/client'
import { App } from './app'
import './style.css'
import './rooms.css'
import './workspace.css'
import './transcript.css'
import './memory.css'
import './team.css'
import './cli.css'
import './projects.css'
import './composer.css'
import './preferences.css'
import './focus.css'
import './compact.css'
import './slash.css'
createRoot(document.getElementById('root')!).render(
  <App simpleStart={new URLSearchParams(location.search).get('simple') === '1'} />,
)
