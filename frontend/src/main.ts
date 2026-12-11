// Frontend entry point: load the global styles and mount the root component.
import { mount } from 'svelte'
import './styles/app.css'
import App from './App.svelte'

// Running inside the real macOS app (a WKWebView, whose user agent has no
// "Safari" token) rather than in a browser? Then turn on the translucent,
// native styling. See styles/app.css.
const ua = navigator.userAgent
if (/Macintosh/.test(ua) && !/Safari|Chrome|Firefox/.test(ua)) {
  document.documentElement.classList.add('native')
}

mount(App, { target: document.getElementById('app')! })
