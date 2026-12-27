export const isPhoneGateway = () =>
  typeof location !== "undefined" &&
  location.protocol === "https:" &&
  location.hostname.endsWith(".ts.net") &&
  ["8443","10000"].includes(location.port);
