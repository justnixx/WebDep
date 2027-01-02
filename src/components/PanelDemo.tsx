export default function PanelDemo({ onExit }: { onExit: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col bg-panel">
      <iframe title="WebDep panel demo" src="./demo-panel/index.html" className="min-h-0 w-full flex-1 border-0" />
      <button type="button" onClick={onExit} className="sticker min-h-11 bg-yellow py-2 text-base text-night max-md:order-first max-md:w-full max-md:rounded-none max-md:border-0 max-md:shadow-none md:fixed md:right-4 md:bottom-4 md:-rotate-2">
        Back to the sketchbook
      </button>
    </div>
  );
}
