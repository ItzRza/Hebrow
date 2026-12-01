/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx,html}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        hebrow: {
          bg: "#121214",
          surface: "#121214",
          surface2: "#1C1C1F",
          border: "#27272A",
          accent: "#3B82F6",
          "accent-2": "#3B82F6",
          text: "#F4F4F5",
          muted: "#A1A1AA",
        },
      },
      borderRadius: {
        xl: "8px",
      },
    },
  },
  plugins: [],
};
