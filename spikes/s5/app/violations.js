window.state = {
	violations: [],
	failures: [],
	errors: [],
	joins: 0,
	messages: [],
};
document.addEventListener("securitypolicyviolation", (event) => {
	window.state.violations.push(
		`${event.effectiveDirective} ${event.blockedURI}`,
	);
});
window.addEventListener("error", (event) => {
	window.state.failures.push(String(event.message));
});
window.addEventListener("unhandledrejection", (event) => {
	window.state.failures.push(String(event.reason));
});
