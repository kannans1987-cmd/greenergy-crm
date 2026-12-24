import type { Config } from 'tailwindcss'

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          green: '#10b981',
          'green-dark': '#059669',
          slate: '#1e293b',
          'slate-dark': '#0f172a',
        },
      },
      fontFamily: {
        sans: ['Inter', '"Noto Sans Tamil"', 'system-ui', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'Inter', '"Noto Sans Tamil"', 'system-ui', 'sans-serif'],
      },
      // Softer, layered shadows with a hint of slate: cards float instead of sitting in boxes
      boxShadow: {
        sm:  '0 1px 2px 0 rgb(15 23 42 / 0.04), 0 2px 8px -2px rgb(15 23 42 / 0.06)',
        DEFAULT: '0 1px 3px 0 rgb(15 23 42 / 0.06), 0 6px 16px -6px rgb(15 23 42 / 0.10)',
        md:  '0 2px 6px -1px rgb(15 23 42 / 0.06), 0 12px 28px -8px rgb(15 23 42 / 0.14)',
      },
      keyframes: {
        slideInLeft: { from: { transform: 'translateX(-100%)' }, to: { transform: 'none' } },
        fadeInFast:  { from: { opacity: '0' }, to: { opacity: '1' } },
        popIn:       { from: { opacity: '0', transform: 'scale(.96) translateY(-4px)' }, to: { opacity: '1', transform: 'none' } },
        floaty:      { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-6px)' } },
        spinSlow:    { to: { transform: 'rotate(360deg)' } },
      },
      animation: {
        slideInLeft: 'slideInLeft .28s cubic-bezier(.2,.8,.2,1)',
        fadeInFast:  'fadeInFast .2s ease',
        popIn:       'popIn .18s cubic-bezier(.2,.8,.2,1)',
        floaty:      'floaty 5s ease-in-out infinite',
        spinSlow:    'spinSlow 40s linear infinite',
      },
    },
  },
  plugins: [],
}
export default config
