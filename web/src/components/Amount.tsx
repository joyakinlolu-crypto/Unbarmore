/** An amount that the eye on Home can hide: the real figure and "₦•••" are both drawn, and the page class decides which one shows. */
export default function Amount({ text }: { text: string }) {
  return (<><span className="amt-show">{text}</span><span className="amt-hide" aria-label="hidden amount">₦•••</span></>);
}
