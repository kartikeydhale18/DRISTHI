import React from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import VerifyPage from './pages/VerifyPage.jsx';
import AdminPage from './pages/AdminPage.jsx';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<VerifyPage />} />
        <Route path="/v/:token" element={<VerifyPage />} />
        <Route path="/admin" element={<AdminPage />} />
      </Routes>
    </BrowserRouter>
  );
}
