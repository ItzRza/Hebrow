/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx,html}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        hebrow: {
          bg: "#080a10",
          surface: "#0f1219",
          surface2: "#161a24",
          border: "#232838",
          accent: "#6ee7b7",
          "accent-2": "#5b8cff",
          text: "#e6e6ea",
          muted: "#8a8f9d",
        },
      },
      borderRadius: {
        xl: "0.875rem",
      },
    },
  },
  plugins: [],
};
