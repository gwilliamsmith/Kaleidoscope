package SwingElements;

import EventScheduler.EventScheduler;
import graphvisualizer.Graph;

/** Headless stand-in for the Swing JFrame, with only what the simulation core touches. */
public class Base {
    public static Graph graph;
    public EventScheduler scheduler = new EventScheduler();
    private final Canvas canvas = new Canvas();

    public Canvas getCanvas() { return canvas; }
    public Graph getGraph() { return graph; }
    public void pause() { }
}
