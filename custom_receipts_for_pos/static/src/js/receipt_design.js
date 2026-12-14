/** @odoo-module */
import { OrderReceipt } from "@point_of_sale/app/screens/receipt_screen/receipt/order_receipt";
import { patch } from "@web/core/utils/patch";
import { useState, Component, xml } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

patch(OrderReceipt.prototype, {
    setup(){
        super.setup();
        this.state = useState({
            template: true,
        })
        this.pos = useState(useService("pos"));
    },
    get templateProps() {
        const order = this.pos.get_order();
        const receipt = this.props.data || (order ? order.export_for_printing(this.pos.base_url, {}) : {});
        return {
            data: this.props.data,
            order: order,
            receipt: receipt,
            orderlines: this.props.data.orderlines,
            paymentlines: receipt.paymentlines || [],
        };
    },
    get templateComponent() {
        var mainRef = this;
        return class extends Component {
            setup() {}
            static template = xml`${mainRef.pos.config.design_receipt}`
        };
    },
    get isTrue() {
        return this.env.services.pos.config.is_custom_receipt;
    }
});
