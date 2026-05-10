/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./renderer/**/*.{html,js}"],
  theme: {
    extend: {
      colors: {
        bg: {
          primary: '#1a0a2e',
          secondary: '#12071f',
          card: '#221340',
          hover: '#2d1a52',
        },
        accent: {
          DEFAULT: '#a855f7',
          glow: '#c084fc',
          dark: '#7c3aed',
        }
      }
    },
  },
  plugins: [],
}
