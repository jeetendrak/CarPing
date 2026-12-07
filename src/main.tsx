import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { registerCarPingServiceWorker } from './services/serviceWorkerRegistration.ts';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);
void registerCarPingServiceWorker();
