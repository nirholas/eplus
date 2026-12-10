import { mount } from 'svelte';
import './app.pcss';
import App from './App.svelte';

// Svelte 5 components are functions, not classes: `new App()` runs outside an
// effect root and fails with effect_orphan, leaving a blank page.
const app = mount(App, {
	target: document.getElementById('app'),
});

export default app;
