import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './app.jsx';
// In a proper React project, you'd typically import your main CSS/Tailwind here:
// import './index.css'; 

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);