import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@valcriss/backoffice-ds-tokens/css';
import '@valcriss/backoffice-ds-ui/styles.css';
import { App } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
