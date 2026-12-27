/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        console: {
          bg: '#0b0f17',
          panel: '#111827',
          panelAlt: '#0f1623',
          border: '#1f2937',
          borderLight: '#334155',
          amber: '#f59e0b',
          cyan: '#22d3ee',
          blue: '#38bdf8',
          orange: '#fb923c',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
