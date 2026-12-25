// What a script moves takes as long, and eases in the same way, as what style.css
// moves with --smooth and --ease.
export const timing = { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' }

/** Whether the owner asked the device for less motion. */
export const isStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches
