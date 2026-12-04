import { render } from 'preact';
import { App } from './App';
import '@fontsource/schibsted-grotesk/400.css';
import '@fontsource/schibsted-grotesk/700.css';
import './theme.css';
import './styles.css';

// Embedded in an iframe the frame is already the container, so shed the
// standalone page chrome (outer background, centering, card shadow/border)
// and let the card fill the frame. Append ?embed=0 to force the framed look.
// In any frame the host sizes us from our reported height, so viewport-relative heights would
// feed back on themselves: .in-iframe gives the board's columns a fixed height cap instead.
if (window.self !== window.top) {
  document.documentElement.classList.add('in-iframe');
  if (new URLSearchParams(location.search).get('embed') !== '0') document.documentElement.classList.add('embedded');
}

const root = document.getElementById('root');
if (root) render(<App />, root);
